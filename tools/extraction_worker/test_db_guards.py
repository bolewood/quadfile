from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import worker
from db_guards import (
    BulkReaderLease,
    MemoryFloor,
    lease_holder_label,
    read_db_mem_available_mb,
)
from test_extraction_run_ledger import FakeDocumentsQuery

METRICS = b"""# HELP node_memory_MemAvailable_bytes Memory information field MemAvailable_bytes.
# TYPE node_memory_MemAvailable_bytes gauge
node_memory_MemAvailable_bytes{service_type="db"} 4.194304e+08
node_memory_MemTotal_bytes{service_type="db"} 1.924e+09
"""


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0
        self.sleeps: list[float] = []

    def clock(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


class FakeLeaseStore:
    """The SQL functions' behaviour, enough for the client side."""

    def __init__(self, holder: str | None = None, fail: Exception | None = None) -> None:
        self.holder = holder
        self.fail = fail
        self.fail_acquire_after: int | None = None
        self.calls: list[tuple[str, dict]] = []
        self.steal_after_calls: int | None = None

    def rpc(self, name: str, payload: dict):
        self.calls.append((name, payload))

        def execute():
            if self.fail is not None:
                raise self.fail
            if (self.fail_acquire_after is not None and name == "acquire_worker_lease"
                    and len(self.calls) > self.fail_acquire_after):
                raise TimeoutError("read timed out")
            if self.steal_after_calls is not None and len(self.calls) > self.steal_after_calls:
                self.holder = "operator:local:thief"
            if name == "acquire_worker_lease":
                if self.holder in (None, payload["p_holder"]):
                    self.holder = payload["p_holder"]
                    return SimpleNamespace(data=[{"acquired": True, "holder": self.holder}])
                return SimpleNamespace(data=[{"acquired": False, "holder": self.holder}])
            if name == "release_worker_lease":
                released = self.holder == payload["p_holder"]
                if released:
                    self.holder = None
                return SimpleNamespace(data=released)
            raise AssertionError(f"unexpected rpc {name}")

        return SimpleNamespace(execute=execute)


class ReadMetricsTests(unittest.TestCase):
    def test_reads_available_memory_in_mb_with_basic_auth(self) -> None:
        seen = {}

        def opener(request, timeout):
            seen["url"] = request.full_url
            seen["auth"] = request.headers["Authorization"]
            return SimpleNamespace(read=lambda: METRICS)

        mb = read_db_mem_available_mb("https://x.supabase.co/", "k", opener=opener)
        self.assertEqual(mb, 400.0)
        self.assertEqual(seen["url"], "https://x.supabase.co/customer/v1/privileged/metrics")
        self.assertTrue(seen["auth"].startswith("Basic "))

    def test_strict_metric_line(self) -> None:
        def body(text):
            return lambda request, timeout: SimpleNamespace(read=lambda: text.encode())

        self.assertEqual(read_db_mem_available_mb(
            "https://x", "k", opener=body("node_memory_MemAvailable_bytes 4.194304e+08 1733000000000\n")), 400.0)
        self.assertIsNone(read_db_mem_available_mb(
            "https://x", "k", opener=body("node_memory_MemAvailable_bytes NaN\n")))
        self.assertIsNone(read_db_mem_available_mb(
            "https://x", "k", opener=body("node_memory_MemAvailable_bytes_total 5\n")))

    def test_unreadable_metrics_give_none(self) -> None:
        def failing(request, timeout):
            raise OSError("down")

        self.assertIsNone(read_db_mem_available_mb("https://x", "k", opener=failing))
        no_line = lambda request, timeout: SimpleNamespace(read=lambda: b"other_metric 1\n")
        self.assertIsNone(read_db_mem_available_mb("https://x", "k", opener=no_line))


class MemoryFloorTests(unittest.TestCase):
    def floor(self, readings, floor_mb=380, max_wait=1800):
        clock = FakeClock()
        values = iter(readings)
        logs: list[str] = []
        guard = MemoryFloor(
            floor_mb, max_wait, lambda: next(values),
            poll_seconds=45, sleep=clock.sleep, clock=clock.clock, log=logs.append,
        )
        return guard, clock, logs

    def test_above_floor_goes_on_without_waiting(self) -> None:
        guard, clock, _ = self.floor([500.0])
        self.assertEqual(guard.wait(), "ok")
        self.assertEqual(clock.sleeps, [])
        self.assertEqual(guard.waits, 0)

    def test_waits_until_memory_recovers(self) -> None:
        guard, clock, logs = self.floor([300.0, 350.0, 420.0])
        self.assertEqual(guard.wait(), "ok")
        self.assertEqual(clock.sleeps, [45, 45])
        self.assertEqual(guard.waits, 1)
        self.assertIn("recovered", logs[-1])

    def test_stops_when_memory_stays_low_without_overshooting(self) -> None:
        guard, clock, logs = self.floor([300.0] * 100, max_wait=100)
        self.assertEqual(guard.wait(), "low")
        self.assertEqual(clock.sleeps, [45, 45, 10])
        self.assertIn("stopping", logs[-1])

    def test_unreadable_metrics_at_the_start_do_not_block(self) -> None:
        guard, clock, logs = self.floor([None, None])
        self.assertEqual(guard.wait(), "ok")
        self.assertEqual(guard.wait(), "ok")
        self.assertEqual(len(logs), 1)

    def test_unreadable_metrics_after_a_low_reading_keep_waiting(self) -> None:
        # A host short of memory may also answer the metrics call badly.
        guard, clock, _ = self.floor([300.0, None, None, 420.0])
        self.assertEqual(guard.wait(), "ok")
        self.assertEqual(clock.sleeps, [45, 45, 45])

    def test_slow_reads_count_against_the_budget(self) -> None:
        clock = FakeClock()

        def slow_low_read():
            clock.now += 15
            return 300.0

        guard = MemoryFloor(380, 1800, slow_low_read, poll_seconds=45,
                            sleep=clock.sleep, clock=clock.clock, log=lambda _: None)
        self.assertEqual(guard.wait(budget_seconds=10), "low")
        self.assertEqual(clock.sleeps, [])

    def test_wait_is_capped_by_the_run_budget(self) -> None:
        guard, clock, _ = self.floor([300.0] * 100)
        self.assertEqual(guard.wait(budget_seconds=60), "low")
        self.assertEqual(clock.now, 60)

    def test_keep_alive_failure_stops_the_wait(self) -> None:
        guard, clock, _ = self.floor([300.0] * 100)
        calls = []
        self.assertEqual(guard.wait(keep_alive=lambda: calls.append(1) or len(calls) < 2), "stopped")
        self.assertEqual(len(calls), 2)

    def test_floor_zero_turns_the_check_off(self) -> None:
        guard, _, _ = self.floor([], floor_mb=0)
        self.assertEqual(guard.wait(), "ok")

    def test_logs_carry_no_memory_figures(self) -> None:
        # GitHub workflow logs are public.
        guard, _, logs = self.floor([312.5, 421.25])
        guard.wait()
        text = " ".join(logs)
        self.assertNotIn("312", text)
        self.assertNotIn("421", text)
        self.assertNotIn("380", text)


class LeaseTests(unittest.TestCase):
    def test_acquire_renew_release(self) -> None:
        store = FakeLeaseStore()
        lease = BulkReaderLease(store, "operator:local:a", 1800, log=lambda _: None)
        self.assertTrue(lease.acquire())
        self.assertEqual(lease.state(), "held")
        self.assertTrue(lease.renew())
        lease.release()
        self.assertIsNone(store.holder)
        self.assertEqual([c[0] for c in store.calls],
                         ["acquire_worker_lease", "acquire_worker_lease", "release_worker_lease"])
        self.assertEqual(store.calls[0][1]["p_ttl_seconds"], 1800)

    def test_held_by_another_run(self) -> None:
        store = FakeLeaseStore(holder="schedule:gha-1:ffff")
        lease = BulkReaderLease(store, "operator:local:a", 1800, log=lambda _: None)
        self.assertFalse(lease.acquire())
        self.assertEqual(lease.held_by, "schedule:gha-1:ffff")
        lease.release()
        self.assertEqual(len(store.calls), 1)  # nothing to release

    def test_timeouts_are_retried_then_end_the_run_without_work(self) -> None:
        store = FakeLeaseStore(fail=TimeoutError("read timed out"))
        lease = BulkReaderLease(store, "operator:local:a", 1800, log=lambda _: None, sleep=lambda _: None)
        self.assertFalse(lease.acquire())
        self.assertEqual(lease.state(), "error")
        self.assertEqual(len(store.calls), 3)
        store.fail = None
        lease.release()  # the first call may have created the row
        self.assertEqual(store.calls[-1][0], "release_worker_lease")

    def test_renewal_failures_past_expiry_lose_the_lease(self) -> None:
        clock = FakeClock()
        store = FakeLeaseStore()
        lease = BulkReaderLease(store, "operator:local:a", 60, log=lambda _: None,
                                sleep=clock.sleep, clock=clock.clock)
        self.assertTrue(lease.acquire())
        store.fail_acquire_after = 1
        clock.now = 20
        self.assertTrue(lease.renew())   # failed, but most of the TTL is left
        clock.now = 31
        self.assertFalse(lease.renew())  # failed with under half left
        self.assertEqual(lease.state(), "lost")
        store.fail_acquire_after = None
        lease.release()                  # the failed call may have extended it
        self.assertEqual(store.calls[-1][0], "release_worker_lease")

    def test_refused_lease_is_not_released(self) -> None:
        store = FakeLeaseStore(holder="schedule:gha-1:ffff")
        lease = BulkReaderLease(store, "operator:local:a", 1800, log=lambda _: None)
        self.assertFalse(lease.acquire())
        lease.release()
        self.assertEqual([c[0] for c in store.calls], ["acquire_worker_lease"])

    def test_error_text_containing_digits_is_not_a_missing_function(self) -> None:
        store = FakeLeaseStore(fail=TimeoutError("connect to 10.0.0.1:42883 timed out"))
        lease = BulkReaderLease(store, "operator:local:a", 1800, log=lambda _: None, sleep=lambda _: None)
        self.assertFalse(lease.acquire())
        self.assertEqual(lease.state(), "error")

    def test_missing_rpc_fails_open(self) -> None:
        store = FakeLeaseStore(fail=RuntimeError("{'code': 'PGRST202', 'message': 'Could not find the function public.acquire_worker_lease'}"))
        lease = BulkReaderLease(store, "operator:local:a", 1800, log=lambda _: None)
        self.assertTrue(lease.acquire())
        self.assertEqual(lease.state(), "unavailable")
        self.assertTrue(lease.renew())

    def test_lost_lease_stops_the_run(self) -> None:
        store = FakeLeaseStore()
        store.steal_after_calls = 1
        lease = BulkReaderLease(store, "operator:local:a", 1800, log=lambda _: None)
        self.assertTrue(lease.acquire())
        self.assertFalse(lease.renew())
        self.assertEqual(lease.held_by, "operator:local:thief")
        lease.release()
        self.assertEqual(store.holder, "operator:local:thief")

    def test_long_host_label_keeps_the_random_suffix(self) -> None:
        a = lease_holder_label("operator", {"QUADFILE_WORKER_HOST_LABEL": "x" * 300})
        b = lease_holder_label("operator", {"QUADFILE_WORKER_HOST_LABEL": "x" * 300})
        self.assertLessEqual(len(a), 200)
        self.assertNotEqual(a, b)

    def test_holder_label_has_no_hostname(self) -> None:
        self.assertTrue(lease_holder_label("schedule", {"GITHUB_RUN_ID": "42"}).startswith("schedule:gha-42:"))
        self.assertTrue(lease_holder_label("operator", {"QUADFILE_WORKER_HOST_LABEL": "a"}).startswith("operator:host-a:"))
        self.assertTrue(lease_holder_label("operator", {}).startswith("operator:local:"))


class FakeMainClientWithLease(FakeLeaseStore):
    def __init__(self, docs: list[dict], holder: str | None = None) -> None:
        super().__init__(holder=holder)
        self.docs = docs

    def table(self, name: str):
        if name == "institution_directory":
            return FakeDocumentsQuery([])
        if name != "cds_documents":
            raise AssertionError(f"unexpected table: {name}")
        return FakeDocumentsQuery(self.docs)


DOC = {
    "id": "00000000-0000-0000-0000-000000000001",
    "school_id": "harvey-mudd-college",
    "cds_year": "2025-26",
    "detected_year": "2025-26",
    "source_format": "pdf_flat",
    "extraction_status": "extraction_pending",
    "discovered_at": "2026-09-12T00:00:00+00:00",
    "source_sha256": "x",
}


SIX_DOCS = [
    dict(DOC, id=f"00000000-0000-0000-0000-00000000000{n}", school_id=f"school-{n}")
    for n in range(1, 7)
]


class MainGuardIntegrationTests(unittest.TestCase):
    def run_main(self, client, memory, *extra_args: str):
        finalized: list[dict] = []
        extracted: list[str] = []

        def capture_finalize(_client, **kwargs):
            finalized.append(kwargs)
            return True

        def fake_extract(_client, doc, *_args, **_kwargs):
            extracted.append(doc["id"])
            return worker.extraction_success("tier6_extracted (42 fields)")

        with tempfile.TemporaryDirectory() as tmp:
            summary_path = Path(tmp) / "summary.json"
            with (
                patch("sys.argv", ["worker.py", "--env", f"{tmp}/.env", "--skip-projection-refresh",
                                   "--summary-json", str(summary_path), *extra_args]),
                patch("dependency_check.check_environment", return_value=[]),
                patch.object(worker, "load_env", return_value={
                    "SUPABASE_URL": "https://example.supabase.co",
                    "SUPABASE_SERVICE_ROLE_KEY": "test-role",
                }),
                patch.object(worker, "create_client", return_value=client),
                patch.object(worker, "load_schema_registry", return_value={
                    "2025-26": (Path(tmp) / "schema.json", {"schema_version": "2025-26", "fields": []}),
                }),
                patch.object(worker, "build_cell_maps_for_schemas", return_value={}),
                patch.object(worker, "count_extraction_pending", return_value=0),
                patch.object(worker, "read_db_mem_available_mb", side_effect=memory),
                patch("db_guards.time.sleep", lambda _s: None),
                patch.object(worker, "finalize_extraction_run", side_effect=capture_finalize),
                patch.object(worker, "extract_one", side_effect=fake_extract),
            ):
                code = worker.main()
                # A finished run's summary goes through finalize_extraction_run
                # (patched here); a lease-held exit writes its own file.
                if finalized:
                    summary = finalized[0]["summary"]
                elif summary_path.exists():
                    summary = json.loads(summary_path.read_text())
                else:
                    summary = None
        return code, finalized, extracted, summary

    def test_lease_held_by_another_run_exits_without_work(self) -> None:
        client = FakeMainClientWithLease([DOC], holder="schedule:gha-7:abcd")
        code, finalized, extracted, summary = self.run_main(client, lambda *_: 900.0)
        self.assertEqual(code, 0)
        self.assertEqual(finalized, [])
        self.assertEqual(extracted, [])
        self.assertEqual(summary["bulk_reader_lease"], "held_by_other")
        self.assertEqual(summary["lease_held_by"], "schedule:gha-7:abcd")
        self.assertEqual(summary["stopped_reason"], "complete")
        self.assertEqual(client.holder, "schedule:gha-7:abcd")

    def test_run_takes_renews_and_releases_the_lease(self) -> None:
        client = FakeMainClientWithLease([DOC])
        code, finalized, extracted, summary = self.run_main(client, lambda *_: 900.0)
        self.assertEqual(code, 0)
        self.assertEqual(extracted, [DOC["id"]])
        self.assertEqual(summary["bulk_reader_lease"], "held")
        self.assertIsNone(client.holder)
        names = [c[0] for c in client.calls]
        self.assertEqual(names, ["acquire_worker_lease", "acquire_worker_lease", "release_worker_lease"])

    def test_low_database_memory_stops_before_the_document(self) -> None:
        client = FakeMainClientWithLease(SIX_DOCS)
        code, finalized, extracted, summary = self.run_main(
            client, lambda *_: 100.0, "--db-memory-wait-minutes", "0",
        )
        self.assertEqual(code, 0)
        self.assertEqual(extracted, [])
        self.assertEqual(summary["stopped_reason"], "deadline")
        self.assertEqual(summary["early_stop_cause"], "db_memory_low")
        self.assertEqual(finalized[0]["summary"]["stopped_reason"], "deadline")
        self.assertIsNone(client.holder)  # released even on a guard stop

    def test_lease_check_failure_exits_2_without_work(self) -> None:
        client = FakeMainClientWithLease([DOC])
        client.fail_acquire_after = 0
        with patch("db_guards.time.sleep", lambda _s: None):
            code, finalized, extracted, summary = self.run_main(client, lambda *_: 900.0)
        self.assertEqual(code, 2)
        self.assertEqual(extracted, [])
        self.assertEqual(finalized, [])
        self.assertEqual(summary["bulk_reader_lease"], "error")
        self.assertEqual(summary["stopped_reason"], "error")

    def test_lease_is_renewed_after_a_memory_wait(self) -> None:
        client = FakeMainClientWithLease(SIX_DOCS)
        readings = iter([100.0, 900.0] + [900.0] * 5)
        code, _, extracted, _ = self.run_main(client, lambda *_: next(readings))
        self.assertEqual(code, 0)
        self.assertEqual(len(extracted), 6)
        names = [c[0] for c in client.calls]
        # take; first document: renew during the wait, renew before it;
        # five more renewals; release
        self.assertEqual(names, ["acquire_worker_lease"] * 8 + ["release_worker_lease"])

    def test_small_run_skips_the_health_check(self) -> None:
        client = FakeMainClientWithLease(SIX_DOCS[:5])
        reads = []
        code, _, extracted, summary = self.run_main(client, lambda *_: reads.append(1) or 100.0)
        self.assertEqual(code, 0)
        self.assertEqual(len(extracted), 5)
        self.assertEqual(reads, [])
        self.assertIsNone(summary["early_stop_cause"])

    def test_no_lease_switch_skips_the_rpcs(self) -> None:
        client = FakeMainClientWithLease([DOC])
        code, _, extracted, summary = self.run_main(client, lambda *_: 900.0, "--no-bulk-reader-lease")
        self.assertEqual(code, 0)
        self.assertEqual(extracted, [DOC["id"]])
        self.assertEqual(client.calls, [])
        self.assertEqual(summary["bulk_reader_lease"], "skipped")


if __name__ == "__main__":
    unittest.main()
