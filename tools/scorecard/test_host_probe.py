"""Unit tests for the owned-host College Scorecard release probe wrapper and systemd units."""

from __future__ import annotations

import datetime as dt
import os
import tempfile
import unittest
from pathlib import Path

from tools.scorecard.host import quadfile_scorecard_probe as host_probe

REPO_ROOT = Path(__file__).resolve().parents[2]
HOST_DIR = REPO_ROOT / "tools" / "scorecard" / "host"


class ScorecardHostProbeTests(unittest.TestCase):
    def test_validate_env_file_enforces_mode_600_and_required_keys(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            env_path = Path(tmp) / "worker.env"
            env_path.write_text(
                "SUPABASE_URL=https://example.supabase.co\nSUPABASE_SERVICE_ROLE_KEY=secret123\n",
                encoding="utf-8",
            )
            os.chmod(env_path, 0o644)
            with self.assertRaisesRegex(host_probe.WrapperError, "mode 0600"):
                host_probe.validate_env_file(env_path, required=host_probe.REQUIRED_WORKER_ENV)

            os.chmod(env_path, 0o600)
            parsed = host_probe.validate_env_file(env_path, required=host_probe.REQUIRED_WORKER_ENV)
            self.assertEqual(parsed["SUPABASE_URL"], "https://example.supabase.co")
            self.assertEqual(parsed["SUPABASE_SERVICE_ROLE_KEY"], "secret123")

            bad_quotes = Path(tmp) / "quoted.env"
            bad_quotes.write_text('GH_TOKEN="quoted"\n', encoding="utf-8")
            os.chmod(bad_quotes, 0o600)
            with self.assertRaisesRegex(host_probe.WrapperError, "quotes"):
                host_probe.validate_env_file(bad_quotes, required=("GH_TOKEN",))

    def test_old_run_dirs_prunes_beyond_retention(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            keep = root / "20261201T151700Z-schedule"
            drop = root / "20261001T151700Z-schedule"
            other = root / "unrelated-dir"
            for d in (keep, drop, other):
                d.mkdir()
            now = dt.datetime(2026, 12, 12, 18, 0, tzinfo=dt.timezone.utc)
            self.assertEqual(host_probe.old_run_dirs(root, now, days=30), [drop])

    def test_systemd_units_match_owned_host_conventions(self) -> None:
        service = (HOST_DIR / "quadfile-scorecard-probe.service").read_text(encoding="utf-8")
        timer = (HOST_DIR / "quadfile-scorecard-probe.timer").read_text(encoding="utf-8")

        self.assertIn("User=quadfile", service)
        self.assertIn("Group=quadfile", service)
        self.assertIn("Environment=QUADFILE_ROOT=/srv/quadfile", service)
        self.assertIn("quadfile_scorecard_probe.py scheduled", service)
        self.assertIn("NoNewPrivileges=yes", service)
        self.assertIn("ProtectHome=yes", service)

        self.assertIn("OnCalendar=Mon *-*-* 15:17:00 UTC", timer)
        self.assertIn("Persistent=true", timer)
        self.assertIn("WantedBy=timers.target", timer)


if __name__ == "__main__":
    unittest.main()
