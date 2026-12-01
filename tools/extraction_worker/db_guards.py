"""Guards that keep a worker run gentle on the production database.

Two guards, both used by worker.py for every run that processes documents:

- ``MemoryFloor``: before each document, read the database host's available
  memory and wait while it is below a floor; stop the run gracefully if it
  stays low. The run's remaining documents are left for the next run.
- ``BulkReaderLease``: one row in ``public.worker_leases`` (migration
  ``20261201120000_worker_leases.sql``) so only one bulk reader runs at a
  time, wherever it runs (an owned host, the GitHub runner, an operator's
  machine). Taken at start, renewed before each document, released at the
  end; an expired lease can be taken over.

Both fail open: if the metrics endpoint cannot be read, or the lease RPCs do
not exist yet (the migration is applied after merge), the run continues and
says so. A guard that blocked every extraction on its own failure would do
more harm than the run it guards.
"""
from __future__ import annotations

import base64
import os
import time
import urllib.request
import uuid
from typing import Any, Callable, Optional

DEFAULT_MEMORY_FLOOR_MB = 380
DEFAULT_MEMORY_WAIT_MINUTES = 30
MEMORY_POLL_SECONDS = 45

LEASE_NAME = "bulk_reader"
DEFAULT_LEASE_TTL_MINUTES = 30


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
        body = opener(request, timeout=timeout).read().decode("utf-8", "replace")
    except Exception:
        return None
    for line in body.splitlines():
        if line.startswith("node_memory_MemAvailable_bytes"):
            try:
                return float(line.split()[-1]) / (1024 * 1024)
            except ValueError:
                return None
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

    def wait(self) -> bool:
        """True to go on with the next document, False to stop the run."""
        if self.floor_mb <= 0:
            return True
        started: Optional[float] = None
        while True:
            available = self.read()
            if available is None:
                if not self.unreadable_reported:
                    self.log("database health check: metrics unreadable; continuing without it")
                    self.unreadable_reported = True
                return True
            if available >= self.floor_mb:
                if started is not None:
                    self.log(f"database health check: recovered after {self.clock() - started:.0f} s")
                return True
            if started is None:
                started = self.clock()
                self.waits += 1
                self.log(f"database health check: below the floor; waiting up to {self.max_wait_seconds / 60:g} min")
            if self.clock() - started >= self.max_wait_seconds:
                self.log("database health check: still below the floor; stopping the run gracefully")
                return False
            self.sleep(self.poll_seconds)


def lease_holder_label(trigger: str, env: Optional[dict[str, str]] = None) -> str:
    """Who holds the lease, without hostnames: logs of GitHub runs are public."""
    env = dict(os.environ) if env is None else env
    if env.get("GITHUB_RUN_ID"):
        where = f"gha-{env['GITHUB_RUN_ID']}"
    elif env.get("QUADFILE_WORKER_HOST_LABEL"):
        where = f"host-{env['QUADFILE_WORKER_HOST_LABEL']}"
    else:
        where = "local"
    return f"{trigger}:{where}:{uuid.uuid4().hex[:8]}"[:200]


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
    ) -> None:
        self.client = client
        self.holder = holder
        self.ttl_seconds = ttl_seconds
        self.name = name
        self.log = log
        self.active = False
        self.unavailable = False
        self.held_by: Optional[str] = None

    def state(self) -> str:
        if self.unavailable:
            return "unavailable"
        return "held" if self.active else "not_held"

    def _acquire_rpc(self) -> dict[str, Any]:
        data = self.client.rpc("acquire_worker_lease", {
            "p_name": self.name,
            "p_holder": self.holder,
            "p_ttl_seconds": self.ttl_seconds,
        }).execute().data
        row = data[0] if isinstance(data, list) else data
        if not isinstance(row, dict) or "acquired" not in row:
            raise ValueError("acquire_worker_lease returned no row")
        return row

    def acquire(self) -> bool:
        """True when this run may go on (lease taken, or lease unavailable)."""
        try:
            row = self._acquire_rpc()
        except Exception as exc:
            self.unavailable = True
            self.log(f"bulk-reader lease unavailable ({type(exc).__name__}); continuing without it")
            return True
        if row["acquired"]:
            self.active = True
            self.log(f"bulk-reader lease taken by {self.holder}")
            return True
        self.held_by = str(row.get("holder") or "unknown")
        return False

    def renew(self) -> bool:
        """False only when another run has taken the lease from this one."""
        if not self.active:
            return True
        try:
            row = self._acquire_rpc()
        except Exception as exc:
            self.log(f"bulk-reader lease renewal failed ({type(exc).__name__}); continuing")
            return True
        if row["acquired"]:
            return True
        self.active = False
        self.held_by = str(row.get("holder") or "unknown")
        self.log(f"bulk-reader lease lost to {self.held_by}; stopping the run gracefully")
        return False

    def release(self) -> None:
        if not self.active:
            return
        try:
            self.client.rpc("release_worker_lease", {
                "p_name": self.name,
                "p_holder": self.holder,
            }).execute()
            self.active = False
        except Exception as exc:
            self.log(f"bulk-reader lease release failed ({type(exc).__name__}); it expires on its own")
