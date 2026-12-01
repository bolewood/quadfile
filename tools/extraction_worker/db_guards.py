"""Guards that keep a worker run gentle on the production database.

Two guards, both used by worker.py for every run that processes documents:

- ``MemoryFloor``: before each document, read the database host's available
  memory and wait while it is below a floor; stop the run gracefully if it
  stays low. The run's remaining documents are left for the next run.
- ``BulkReaderLease``: one row in ``public.worker_leases`` (migration
  ``20261201120000_worker_leases.sql``) so only one bulk reader runs at a
  time, wherever it runs (an owned host, the GitHub runner, an operator's
  machine). Taken at start, renewed during waits and before each document,
  released at the end; an expired lease can be taken over.

Failing open is limited to the guard being absent: if the metrics endpoint
cannot be read when a document starts, or the lease functions are not
deployed yet (the migration is applied after merge), the run continues and
says so. A lease call that fails for another reason (a timeout, a 5xx) is
retried and then ends the run without work: the database is too busy to
answer, which is no time to start a bulk read.
"""
from __future__ import annotations

import base64
import math
import os
import re
import time
import urllib.request
import uuid
from typing import Any, Callable, Optional

DEFAULT_MEMORY_FLOOR_MB = 380
# Runs this small (the scheduled drain) skip the health check.
SMALL_RUN_DOCUMENTS = 5
DEFAULT_MEMORY_WAIT_MINUTES = 30
MEMORY_POLL_SECONDS = 45

LEASE_NAME = "bulk_reader"
DEFAULT_LEASE_TTL_MINUTES = 30
LEASE_RPC_ATTEMPTS = 3

_MEM_AVAILABLE_RE = re.compile(
    r"^node_memory_MemAvailable_bytes(?:\{[^}]*\})?\s+(\S+)(?:\s+\S+)?\s*$"
)
# PostgREST: function not in the schema cache; Postgres: undefined function.
_MISSING_FUNCTION_RE = re.compile(
    r"\bPGRST202\b|['\"]42883['\"]|Could not find the function", re.IGNORECASE
)


def read_db_mem_available_mb(
    url: str,
    key: str,
    *,
    timeout: float = 20,
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> Optional[float]:
    """Available memory on the database host in MB, or None if unreadable.

    Reads the project's Prometheus metrics endpoint with the service key."""
    token = base64.b64encode(f"service_role:{key}".encode()).decode()
    request = urllib.request.Request(
        f"{url.rstrip('/')}/customer/v1/privileged/metrics",
        headers={"Authorization": f"Basic {token}"},
    )
    try:
        response = opener(request, timeout=timeout)
        try:
            body = response.read().decode("utf-8", "replace")
        finally:
            close = getattr(response, "close", None)
            if close:
                close()
    except Exception:
        return None
    for line in body.splitlines():
        match = _MEM_AVAILABLE_RE.match(line)
        if not match:
            continue
        try:
            value = float(match.group(1))
        except ValueError:
            return None
        return value / (1024 * 1024) if math.isfinite(value) and value >= 0 else None
    return None


class MemoryFloor:
    """Wait before a document while the database host is short of memory."""

    def __init__(
        self,
        floor_mb: float,
        max_wait_seconds: float,
        read: Callable[[], Optional[float]],
        *,
        poll_seconds: float = MEMORY_POLL_SECONDS,
        sleep: Optional[Callable[[float], None]] = None,
        clock: Optional[Callable[[], float]] = None,
        log: Callable[[str], None] = print,
    ) -> None:
        self.floor_mb = floor_mb
        self.max_wait_seconds = max_wait_seconds
        self.read = read
        self.poll_seconds = poll_seconds
        self.sleep = sleep or (lambda seconds: time.sleep(seconds))
        self.clock = clock or (lambda: time.monotonic())
        self.log = log
        self.unreadable_reported = False
        self.waits = 0

    def wait(
        self,
        *,
        budget_seconds: Optional[float] = None,
        keep_alive: Optional[Callable[[], bool]] = None,
    ) -> str:
        """'ok' to go on, 'low' if the host stayed low, 'stopped' if
        keep_alive returned False during the wait.

        budget_seconds caps the wait (the run's remaining time before its
        deadline). keep_alive runs between checks (it renews the lease)."""
        if self.floor_mb <= 0:
            return "ok"
        entered = self.clock()  # the budget counts from here, reads included
        started: Optional[float] = None
        while True:
            available = self.read()
            if available is None and started is None:
                # No reading when the document starts: the check is absent.
                if not self.unreadable_reported:
                    self.log("database health check: metrics unreadable; continuing without it")
                    self.unreadable_reported = True
                return "ok"
            if available is not None and available >= self.floor_mb:
                if started is not None:
                    self.log(f"database health check: recovered after {self.clock() - started:.0f} s")
                return "ok"
            # Below the floor, or unreadable after a low reading: keep waiting.
            now = self.clock()
            if started is None:
                started = now
                self.waits += 1
                self.log(f"database health check: below the floor; waiting up to {self.max_wait_seconds / 60:g} min")
            remaining = self.max_wait_seconds - (now - started)
            if budget_seconds is not None:
                remaining = min(remaining, budget_seconds - (now - entered))
            if remaining <= 0:
                self.log("database health check: still below the floor; stopping the run gracefully")
                return "low"
            self.sleep(min(self.poll_seconds, remaining))
            if keep_alive is not None and not keep_alive():
                return "stopped"


def lease_holder_label(trigger: str, env: Optional[dict[str, str]] = None) -> str:
    """Who holds the lease, without hostnames: logs of GitHub runs are public."""
    env = dict(os.environ) if env is None else env
    if env.get("GITHUB_RUN_ID"):
        where = f"gha-{env['GITHUB_RUN_ID']}"
    elif env.get("QUADFILE_WORKER_HOST_LABEL"):
        where = f"host-{env['QUADFILE_WORKER_HOST_LABEL']}"
    else:
        where = "local"
    # The random suffix keeps two runs on one machine apart; keep it whole.
    return f"{f'{trigger}:{where}'[:191]}:{uuid.uuid4().hex[:8]}"


class BulkReaderLease:
    """The single-bulk-reader lease in public.worker_leases."""

    def __init__(
        self,
        client: Any,
        holder: str,
        ttl_seconds: int,
        *,
        name: str = LEASE_NAME,
        log: Callable[[str], None] = print,
        sleep: Optional[Callable[[float], None]] = None,
        clock: Optional[Callable[[], float]] = None,
    ) -> None:
        self.client = client
        self.holder = holder
        self.ttl_seconds = ttl_seconds
        self.name = name
        self.log = log
        self.sleep = sleep or (lambda seconds: time.sleep(seconds))
        self.clock = clock or (lambda: time.monotonic())
        self.active = False
        self.unavailable = False
        self.failed = False
        self.lost = False
        # True from the first acquire call until the database has said this
        # holder has no row (refused, released): a call whose answer was lost
        # may still have created or extended the row.
        self.may_hold = False
        self.held_by: Optional[str] = None
        self.local_expiry: Optional[float] = None

    def state(self) -> str:
        if self.unavailable:
            return "unavailable"
        if self.failed:
            return "error"
        if self.lost:
            return "lost"
        return "held" if self.active else "not_held"

    def _acquire_rpc(self) -> dict[str, Any]:
        sent = self.clock()
        self.may_hold = True
        data = self.client.rpc("acquire_worker_lease", {
            "p_name": self.name,
            "p_holder": self.holder,
            "p_ttl_seconds": self.ttl_seconds,
        }).execute().data
        row = data[0] if isinstance(data, list) else data
        if not isinstance(row, dict) or "acquired" not in row:
            raise ValueError("acquire_worker_lease returned no row")
        if row["acquired"]:
            # Counted from when the call was sent, so the local clock never
            # thinks the lease lasts longer than the database does.
            self.local_expiry = sent + self.ttl_seconds
        return row

    def acquire(self) -> bool:
        """True when this run may go on (lease taken, or the lease functions
        are not deployed). False when another run holds it or the database
        could not answer."""
        last: Optional[Exception] = None
        for attempt in range(LEASE_RPC_ATTEMPTS):
            if attempt:
                self.sleep(2 * attempt)
            try:
                row = self._acquire_rpc()
            except Exception as exc:
                if _MISSING_FUNCTION_RE.search(str(exc)):
                    self.unavailable = True
                    self.may_hold = False
                    self.log("bulk-reader lease functions not deployed; continuing without the lease")
                    return True
                last = exc
                continue
            if row["acquired"]:
                self.active = True
                self.log(f"bulk-reader lease taken by {self.holder}")
                return True
            self.held_by = str(row.get("holder") or "unknown")
            self.may_hold = False
            return False
        self.failed = True
        self.log(f"bulk-reader lease could not be checked ({type(last).__name__}); exiting without work")
        return False

    def renew(self) -> bool:
        """False when this run no longer holds the lease (taken over, or
        renewals failed past its expiry)."""
        if not self.active:
            return True
        try:
            row = self._acquire_rpc()
        except Exception as exc:
            # Less than half the lease left: a document may outlast it.
            if self.local_expiry is not None and self.clock() >= self.local_expiry - self.ttl_seconds / 2:
                self.active = False
                self.lost = True
                self.log(f"bulk-reader lease renewal failed with under half its time left ({type(exc).__name__}); stopping the run gracefully")
                return False
            self.log(f"bulk-reader lease renewal failed ({type(exc).__name__}); retrying before the next document")
            return True
        if row["acquired"]:
            return True
        self.active = False
        self.lost = True
        self.may_hold = False
        self.held_by = str(row.get("holder") or "unknown")
        self.log(f"bulk-reader lease lost to {self.held_by}; stopping the run gracefully")
        return False

    def release(self) -> None:
        # Also after a call whose answer was lost: the row may exist.
        # release_worker_lease deletes only this holder's row, so it is safe.
        if not self.may_hold:
            return
        try:
            self.client.rpc("release_worker_lease", {
                "p_name": self.name,
                "p_holder": self.holder,
            }).execute()
            self.active = False
            self.may_hold = False
        except Exception as exc:
            self.log(f"bulk-reader lease release failed ({type(exc).__name__}); it expires on its own")
