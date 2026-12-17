"""Single-host synthetic performance checks. Only aggregate measurements persist."""
import json
import math
import sqlite3
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.request import Request, urlopen

SCHOOLS = ['brown', 'university-of-notre-dame', 'yale']
ROUTES = {
    'home': '/', 'browse': '/browse?view=shortlist', 'match': '/match',
    'school': '/schools/yale', 'comparison': '/api/browse/schools?schools=' + '%2C'.join(SCHOOLS)
}
INTERVAL = {'browser': 900, 'gateway': 3600, 'database': 3600}
# Checkly runs external HTTP and browser checks; the host schedules origin/DB checks only.
SCHEDULED = ('database', 'gateway')


def http(name):
    # Keep content in memory only, with a hard wall-clock limit including DNS.
    response = subprocess.run([
        'curl', '-fsS', '--compressed', '--max-time', '12', '--max-filesize', '6000000',
        '-w', '\n%{http_code}|%{time_starttransfer}|%header{x-vercel-cache}|%header{server-timing}',
        'https://www.quadfile.org' + ROUTES[name]
    ], capture_output=True, timeout=15)
    body, _, meta = response.stdout.rpartition(b'\n')
    code, ttfb, cache, timing = meta.decode().split('|')
    valid = b'<main' in body and b'</html>' in body
    if name == 'comparison' and code == '200':
        data = json.loads(body)
        valid = data['missing'] == [] and sorted(row['school_id'] for row in data['rows']) == SCHOOLS
    result = dict(ok=not response.returncode and code == '200' and valid, status=int(code),
                  ttfb_ms=round(float(ttfb)*1000), cache=cache if cache in ('HIT','MISS','STALE','BYPASS') else 'other')
    if cache == 'MISS':
        for metric in timing.split(','):
            key, _, value = metric.strip().partition(';dur=')
            if key in ('total', 'supabase_primary') and value.isdigit():
                result[key + '_ms'] = int(value)
    return result


def browser():
    run = subprocess.run(['./node', 'shortlist.cjs'], capture_output=True, timeout=45)
    return json.loads(run.stdout)


def database():
    ref, _, key = json.loads(Path('source.json').read_text())
    req = Request(f'https://{ref}.supabase.co/rest/v1/school_browser_rows?select=school_id&school_id=eq.yale&limit=1',
                  headers={'apikey': key, 'Authorization': 'Bearer ' + key})
    with urlopen(req, timeout=10) as res:
        return dict(ok=json.load(res) == [{'school_id':'yale'}], status=res.status)


# Fixed labels only. Never persist caller-controlled paths, tags or query strings.
ENDPOINTS = ('cds_artifacts', 'cds_documents', 'cds_manifest', 'school_browser_rows',
             'institution_directory', 'school_facts_unified', 'scorecard_summary',
             'fsa_nonpayment_current', 'institution_slug_crosswalk')
APPS = ('web', 'friendly', 'service', 'other')


def gateway_sql():
    from tools.api_usage.classify import SITE_CLIENT_INFO_PREFIXES, FRIENDLY_CLIENT_INFO_PREFIXES

    path = "log_attributes['request.path']"
    tag = "log_attributes['request.headers.x_client_info']"

    def matches(prefixes):
        return " OR ".join(f"startsWith({tag},'{prefix}/')" for prefix in prefixes)

    app = f"""multiIf({matches(SITE_CLIENT_INFO_PREFIXES)},'web',
                     {matches(FRIENDLY_CLIENT_INFO_PREFIXES)},'friendly',
                     log_attributes['request.sb.jwt.apikey.payload.role']='service_role','service','other')"""
    counts = []
    for name in APPS:
        counts.append(f"countIf(app_group='{name}') as {name}_total")
        counts.extend(f"countIf(app_group='{name}' and {path}='/rest/v1/{ep}') as {name}_{ep}" for ep in ENDPOINTS)
    return f"""select count() as requests,
        countIf(startsWith(log_attributes['response.status_code'],'5') or log_attributes['response.status_code']='429') as errors,
        quantile(0.95)(toUInt32OrZero(log_attributes['response.origin_time'])) as p95,
        {', '.join(counts)}
        from (select log_attributes, {app} as app_group from logs where source='edge_logs' and startsWith({path},'/rest/v1/'))"""


def volumes(data):
    result = {}
    for name in APPS:
        row = {ep: int(data[f'{name}_{ep}']) for ep in ENDPOINTS}
        row['other'] = int(data[f'{name}_total']) - sum(row.values())
        if min(row.values()) < 0:
            raise ValueError('Endpoint counts do not reconcile')
        result[name] = row
    if sum(sum(row.values()) for row in result.values()) != int(data['requests']):
        raise ValueError('Application counts do not reconcile')
    return result


def gateway():
    from tools.api_usage.logs_api import LogsClient
    ref, token, _ = json.loads(Path('source.json').read_text())
    end = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    data = LogsClient(token, ref, max_retries=0, timeout=30).query(gateway_sql(), end-timedelta(hours=1), end)[0]
    n, errors = int(data['requests']), int(data['errors'])
    p95 = round(float(data['p95'])) if n else 0
    return dict(ok=n > 0 and errors <= n * .01, requests=n, errors=errors, origin_p95_ms=p95,
                hour_end=int(end.timestamp()), volume=volumes(data))


def record(db, name, now, data):
    limit = 8000 if name == 'browser' else 3000
    slow = data.get('origin_p95_ms', 0) > 1000 if name == 'gateway' else data['ms'] > limit
    previous = db.execute('select ts, bad from checks where name=? order by ts desc limit 2', (name,)).fetchall()
    bad = not data['ok'] or slow
    db.execute('insert into checks values(?,?,?,?)', (name, now, bad, json.dumps(data)))
    db.execute('delete from checks where ts < ?', (now-30*86400,))
    consecutive = previous and previous[0][1] and now-previous[0][0] < 2*INTERVAL.get(name,300)
    if bad and consecutive:
        print('<3>ALERT', name, 'repeated slow or failed check', data, flush=True)
    elif not bad and len(previous)==2 and all(r[1] for r in previous):
        print('<5>Recovered', name, flush=True)


def summary(db, now):
    result = {}
    for name, in db.execute('select distinct name from checks'):
        def window(end):
            rows = db.execute('select data from checks where name=? and ts>? and ts<=?', (name,end-86400,end))
            samples = [json.loads(row[0]) for row in rows]
            values = sorted(s.get('origin_p95_ms',s['ms']) for s in samples if s['ok'])
            extra = {}
            if name == 'gateway':
                # Re-running the probe must never multiply the traffic estimate.
                hours = {s['hour_end']: s['volume'] for s in samples if 'volume' in s}
                extra['hours_observed'] = len(hours)
                extra['requests_by_app'] = {
                    app: {ep: sum(hour[app][ep] for hour in hours.values()) for ep in (*ENDPOINTS, 'other')}
                    for app in APPS
                }
            return dict(**extra, checks=len(samples), failures=len(samples)-len(values),
                        p95_ms=values[math.ceil(len(values)*.95)-1] if values else None)
        last = db.execute('select max(ts) from checks where name=?',(name,)).fetchone()[0]
        result[name] = dict(today=window(now), prior=window(now-86400), stale=now-last>2*INTERVAL.get(name,300))
    return result


def missing_checks(report, expected=SCHEDULED):
    return [name for name in expected if report.get(name, {}).get('stale', True)]


if __name__ == '__main__':
    mode = sys.argv[1]
    db = sqlite3.connect('state/checks.db', timeout=10)
    db.execute('create table if not exists checks(name text, ts integer, bad integer, data text, primary key(name,ts))')
    now = int(time.time())
    if mode == 'daily':
        report = summary(db, now)
        Path('state/daily.json').write_text(json.dumps(report, indent=2))
        for name in missing_checks(report):
            print('<3>ALERT missing checks', name)
        print("Daily performance report saved")
    else:
        for name in (ROUTES if mode == 'http' else [mode]):
            start = time.monotonic()
            try:
                data = http(name) if name in ROUTES else dict(browser=browser, database=database, gateway=gateway)[name]()
            except Exception as exc:
                data = dict(ok=False, reason=type(exc).__name__)
            data['ms'] = round((time.monotonic()-start)*1000)
            with db:
                record(db,name,now,data)
            print(name, "passed" if data["ok"] else "failed")
