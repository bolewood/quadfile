import io
import sqlite3
import unittest
from contextlib import redirect_stdout
from tools.performance.monitor import record, summary


class PerformanceTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.db.execute('create table checks(name text, ts integer, bad integer, data text, primary key(name,ts))')

    def test_alert_and_recovery(self):
        out = io.StringIO()
        with redirect_stdout(out):
            record(self.db, 'browser', 900, dict(ok=False, ms=25000))
            self.assertFalse(out.getvalue())
            record(self.db, 'browser', 1800, dict(ok=True, ms=9000))
            self.assertIn('<3>ALERT', out.getvalue())
            record(self.db, 'browser', 2700, dict(ok=True, ms=500))
            self.assertIn('Recovered', out.getvalue())
        report = summary(self.db, 2700)['browser']
        self.assertEqual(report['today'], dict(checks=3, failures=1, p95_ms=9000))
        self.assertFalse(report['stale'])

    def test_gap_retention_and_trend(self):
        now = 40*86400
        with redirect_stdout(io.StringIO()) as out:
            for ts in (0, now-86401, now-700):
                record(self.db, 'home', ts, dict(ok=False, ms=4000))
            self.assertFalse(out.getvalue())
        self.assertEqual(self.db.execute('select count(*) from checks').fetchone()[0], 2)
        report = summary(self.db, now)['home']
        self.assertTrue(report['stale'])
        self.assertEqual(report['prior']['failures'], 1)
        self.assertEqual(report['today']['failures'], 1)

    def test_gateway_uses_usage_classifier_client_tags(self):
        from tools.api_usage.classify import SITE_CLIENT_INFO_PREFIXES, FRIENDLY_CLIENT_INFO_PREFIXES
        from tools.performance.monitor import gateway_sql
        sql = gateway_sql()
        for prefix in (*SITE_CLIENT_INFO_PREFIXES, *FRIENDLY_CLIENT_INFO_PREFIXES):
            self.assertIn(f"'{prefix}/'", sql)

    def test_gateway_buckets_reconcile_and_deduplicate(self):
        from tools.performance.monitor import APPS, ENDPOINTS, volumes
        data = {f'{app}_{column}': 0 for app in APPS for column in (*ENDPOINTS, 'total')}
        data.update(requests=12, web_total=9, web_cds_artifacts=7, other_total=3)
        volume = volumes(data)
        self.assertEqual(volume['web']['other'], 2)
        for ts in (3700, 3800):
            record(self.db, 'gateway', ts, dict(ok=True, ms=50, hour_end=3600, volume=volume, origin_p95_ms=80))
        report = summary(self.db, 4000)['gateway']['today']
        self.assertEqual(report['hours_observed'], 1)
        self.assertEqual(report['requests_by_app'], volume)
        with self.assertRaises(ValueError):
            volumes(dict(data, web_cds_artifacts=10))
        with self.assertRaises(ValueError):
            volumes(dict(data, requests=13))
