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


def gateway():
    from tools.api_usage.logs_api import LogsClient
    ref, token, _ = json.loads(Path('source.json').read_text())
    end = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    data = LogsClient(token, ref, max_retries=0, timeout=30).query("""
        select count() as requests,
        countIf(startsWith(log_attributes['response.status_code'],'5') or log_attributes['response.status_code']='429') as errors,
        quantile(0.95)(toUInt32OrZero(log_attributes['response.origin_time'])) as p95
        from logs where source='edge_logs' and startsWith(log_attributes['request.path'],'/rest/v1/')
        """, end-timedelta(hours=1), end)[0]
    n, errors = int(data['requests']), int(data['errors'])
    p95 = round(float(data['p95'])) if n else 0
    return dict(ok=n > 0 and errors <= n * .01, requests=n, errors=errors, origin_p95_ms=p95)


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
            return dict(checks=len(samples), failures=len(samples)-len(values),
                        p95_ms=values[math.ceil(len(values)*.95)-1] if values else None)
        last = db.execute('select max(ts) from checks where name=?',(name,)).fetchone()[0]
        result[name] = dict(today=window(now), prior=window(now-86400), stale=now-last>2*INTERVAL.get(name,300))
    return result


if __name__ == '__main__':
    mode = sys.argv[1]
    db = sqlite3.connect('state/checks.db', timeout=10)
    db.execute('create table if not exists checks(name text, ts integer, bad integer, data text, primary key(name,ts))')
    now = int(time.time())
    if mode == 'daily':
        report = summary(db, now)
        Path('state/daily.json').write_text(json.dumps(report, indent=2))
        for name in [*ROUTES,*INTERVAL]:
            if report.get(name,{}).get('stale', True):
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
