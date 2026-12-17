#!/usr/bin/env python3
"""Run the weekly College Scorecard upstream release probe on the owned host.

Runs as the ``quadfile`` system user under systemd (``scorecard-probe`` timer)
or manually by an operator:

    quadfile_scorecard_probe.py scheduled                # weekly systemd timer (trigger=schedule)
    quadfile_scorecard_probe.py run [--dry-run]          # manual operator run (trigger=operator)

Conventions reused from ``tools/extraction_worker/host/quadfile_worker.py``:
- ``QUADFILE_ROOT`` defaults to ``/srv/quadfile``.
- Reads ``SUPABASE_URL`` and ``SUPABASE_SERVICE_ROLE_KEY`` from
  ``/srv/quadfile/etc/worker.env`` (mode 600, owned by ``quadfile``).
- Reads ``GH_TOKEN`` and ``DISCORD_ALERTS_WEBHOOK_URL`` from
  ``/srv/quadfile/etc/scorecard-probe.env`` (mode 600, owned by ``quadfile``),
  keeping GitHub/Discord credentials isolated from the extraction container.
- Takes ``/srv/quadfile/out/.scorecard-probe.lock`` so probe runs never overlap;
  only fast-forwards ``/srv/quadfile/repo`` when the extraction worker's
  ``/srv/quadfile/out/.lock`` is free, so it never collides with an active batch.
- Writes logs and JSON artifacts under ``/srv/quadfile/out/scorecard-probe/``
  and prunes directories older than 30 days.
- Records a finish heartbeat for ``scorecard_release_probe`` on every non-dry-run
  execution, using ``--trigger schedule`` for timer runs so the 10-day SLA stays
  accurate on ``/pipeline-observation``.

Standard library only: runs on the host Python outside Docker. Never prints
secret values.
"""

from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import json
import os
import re
import shutil
import stat
import subprocess
import sys
from pathlib import Path
from typing import Mapping, Optional, Sequence

DEFAULT_ROOT = Path("/srv/quadfile")
DEFAULT_REPO_SLUG = "bolewood/quadfile"
REQUIRED_WORKER_ENV = ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY")
PROBE_ENV_NAMES = ("GH_TOKEN", "DISCORD_ALERTS_WEBHOOK_URL")
ENV_LINE_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)=(.*)$")
ENV_VALUE_RE = re.compile(r"^[^\s'\"\x00-\x1f\x7f]*$")
RUN_DIR_RE = re.compile(r"^(\d{8}T\d{6}Z)-(schedule|operator)$")
LOG_DAYS = 30
SAFE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
FAILED_HEARTBEAT = {
    "new_release": False,
    "update_status": "check_failed",
    "issue_opened": False,
}


class WrapperError(Exception):
    """Configuration or lock error before probe execution starts: exit 2."""


def clean_environment(environ: Mapping[str, str], root: Path) -> dict[str, str]:
    kept = {
        name: value
        for name, value in environ.items()
        if name in ("LANG", "TZ") or name.startswith("LC_")
    }
    return {**kept, "HOME": str(root), "PATH": SAFE_PATH}


def validate_env_file(
    env_file: Path,
    *,
    required: Sequence[str],
    uid: Optional[int] = None,
) -> dict[str, str]:
    """Validate ownership, mode 600, and single-token KEY=VALUE lines. Never echoes values."""
    try:
        st = env_file.stat()
    except OSError as exc:
        raise WrapperError(f"cannot read {env_file}: {exc.strerror or exc}") from exc
    if not stat.S_ISREG(st.st_mode):
        raise WrapperError(f"{env_file} must be a regular file")
    expected_uid = os.getuid() if uid is None else uid
    if st.st_uid != expected_uid:
        raise WrapperError(f"{env_file} must be owned by uid {expected_uid}")
    if stat.S_IMODE(st.st_mode) != 0o600:
        raise WrapperError(f"{env_file} must have mode 0600")

    values: dict[str, str] = {}
    for lineno, raw in enumerate(env_file.read_text(encoding="utf-8").splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        match = ENV_LINE_RE.match(line)
        if not match:
            raise WrapperError(f"{env_file}:{lineno}: malformed assignment")
        name, value = match.group(1), match.group(2)
        if not ENV_VALUE_RE.match(value):
            raise WrapperError(f"{env_file}:{lineno}: {name} contains whitespace, quotes, or control chars")
        values[name] = value

    missing = [name for name in required if not values.get(name)]
    if missing:
        raise WrapperError(f"{env_file} missing required variable(s): {', '.join(missing)}")
    return values


def old_run_dirs(probe_out_dir: Path, now: dt.datetime, days: int = LOG_DAYS) -> list[Path]:
    cutoff = now.astimezone(dt.timezone.utc) - dt.timedelta(days=days)
    old: list[Path] = []
    for child in sorted(probe_out_dir.iterdir()) if probe_out_dir.is_dir() else []:
        match = RUN_DIR_RE.match(child.name)
        if not match or not child.is_dir() or child.is_symlink():
            continue
        started = dt.datetime.strptime(match.group(1), "%Y%m%dT%H%M%SZ").replace(tzinfo=dt.timezone.utc)
        if started < cutoff:
            old.append(child)
    return old


# Same contract as the extraction worker: the deployed branch comes from the
# unit's environment, never from the repo. Both units share /srv/quadfile/repo.
DEPLOY_REF_VARIABLE = "QUADFILE_DEPLOY_REF"
DEPLOY_REF_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,99}")


def deploy_ref(environ: Mapping[str, str]) -> Optional[str]:
    """The branch to check out, or None if the value is not a plain branch name."""
    ref = (environ.get(DEPLOY_REF_VARIABLE) or "main").strip()
    if not DEPLOY_REF_PATTERN.fullmatch(ref) or ".." in ref or ref.endswith((".lock", "/")):
        return None
    return ref


def maybe_update_repo(
    repo: Path, worker_lock_path: Path, base_env: dict[str, str], log, ref: Optional[str] = "main",
) -> None:
    """Move repo to origin's deploy branch if the extraction worker lock is currently free."""
    if ref is None:
        log(f"skipping git pull: {DEPLOY_REF_VARIABLE} is not a plain branch name")
        return
    try:
        worker_lock = open(worker_lock_path, "a+")
    except OSError as exc:
        log(f"skipping git pull: cannot open {worker_lock_path}: {exc.strerror or exc}")
        return
    with worker_lock:
        try:
            fcntl.flock(worker_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            log("extraction worker holds repo lock; using current checkout as-is")
            return
        status = subprocess.run(
            ["git", "-C", str(repo), "status", "--porcelain"],
            check=False,
            text=True,
            capture_output=True,
            env=base_env,
        )
        if status.returncode != 0 or status.stdout.strip():
            log("skipping git pull: checkout is dirty or unreadable")
            return
        fetch = subprocess.run(
            ["git", "-C", str(repo), "fetch", "--prune", "origin", f"refs/heads/{ref}"],
            check=False,
            text=True,
            capture_output=True,
            env=base_env,
        )
        if fetch.returncode != 0:
            log(f"warning: git fetch origin {ref} failed (exit {fetch.returncode}); continuing with current checkout")
            return
        checkout = subprocess.run(
            ["git", "-C", str(repo), "checkout", "--detach", "FETCH_HEAD"],
            check=False,
            text=True,
            capture_output=True,
            env=base_env,
        )
        if checkout.returncode != 0:
            log(f"warning: git checkout {ref} failed (exit {checkout.returncode}); continuing with current checkout")
            return
        rev = subprocess.run(
            ["git", "-C", str(repo), "rev-parse", "--short", "HEAD"],
            check=False,
            text=True,
            capture_output=True,
            env=base_env,
        )
        log(f"repo at origin {ref} ({rev.stdout.strip()})")


def run_step(
    command: Sequence[str],
    *,
    env: Mapping[str, str],
    cwd: Path,
    log_path: Path,
) -> int:
    with open(log_path, "a", encoding="utf-8") as fh:
        proc = subprocess.run(
            list(command),
            check=False,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            env=dict(env),
            cwd=str(cwd),
        )
        if proc.stdout:
            fh.write(proc.stdout)
            sys.stdout.write(proc.stdout)
            sys.stdout.flush()
        return proc.returncode


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="mode", required=True)

    sub.add_parser("scheduled", help="Weekly systemd timer run (trigger=schedule).")

    run_p = sub.add_parser("run", help="Manual operator run (trigger=operator).")
    run_p.add_argument("--dry-run", action="store_true", help="Do not open/edit issues, post to Discord, or record heartbeats.")
    run_p.add_argument("--as-of", default="", help="Optional YYYY-MM-DD override for dry runs.")
    run_p.add_argument("--skip-git-update", action="store_true", help="Do not fetch origin/main before running.")
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    dry_run = bool(getattr(args, "dry_run", False))
    as_of = str(getattr(args, "as_of", "") or "").strip()
    skip_git_update = bool(getattr(args, "skip_git_update", False))
    trigger = "schedule" if args.mode == "scheduled" else "operator"

    root = Path(os.environ.get("QUADFILE_ROOT") or DEFAULT_ROOT)
    repo = root / "repo"
    out_dir = root / "out"
    probe_out_dir = out_dir / "scorecard-probe"
    worker_env_path = root / "etc" / "worker.env"
    probe_env_path = root / "etc" / "scorecard-probe.env"
    repo_slug = os.environ.get("QUADFILE_REPO") or DEFAULT_REPO_SLUG

    try:
        worker_env = validate_env_file(worker_env_path, required=REQUIRED_WORKER_ENV)
        probe_env: dict[str, str] = {}
        if probe_env_path.exists():
            probe_env = validate_env_file(probe_env_path, required=())
        elif not dry_run:
            raise WrapperError(
                f"{probe_env_path} is missing (expected mode 0600 with GH_TOKEN and DISCORD_ALERTS_WEBHOOK_URL)"
            )
    except WrapperError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    out_dir.mkdir(parents=True, exist_ok=True)
    probe_out_dir.mkdir(parents=True, exist_ok=True)

    probe_lock_path = out_dir / ".scorecard-probe.lock"
    try:
        probe_lock = open(probe_lock_path, "a+")
    except OSError as exc:
        print(f"ERROR: cannot open {probe_lock_path}: {exc.strerror or exc}", file=sys.stderr)
        return 2

    with probe_lock:
        try:
            fcntl.flock(probe_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("ERROR: another quadfile scorecard probe run is already active", file=sys.stderr)
            return 2

        now = dt.datetime.now(dt.timezone.utc)
        run_dir = probe_out_dir / f"{now.strftime('%Y%m%dT%H%M%SZ')}-{trigger}"
        run_dir.mkdir(parents=True, exist_ok=False)
        log_path = run_dir / "probe.log"
        summary_path = run_dir / "summary.json"
        heartbeat_path = run_dir / "heartbeat.json"

        def log(msg: str) -> None:
            line = f"[scorecard-probe] {msg}\n"
            with open(log_path, "a", encoding="utf-8") as fh:
                fh.write(line)
            sys.stdout.write(line)
            sys.stdout.flush()

        base_env = clean_environment(os.environ, root)
        if not skip_git_update:
            maybe_update_repo(repo, out_dir / ".lock", base_env, log, deploy_ref(os.environ))

        probe_script = repo / "tools" / "scorecard" / "probe_releases.py"
        heartbeat_script = repo / "tools" / "ops" / "record_heartbeat.py"
        python_bin = sys.executable or "/usr/bin/python3"

        # Step 1: read-only upstream check + Supabase scorecard_releases lookup.
        probe_cmd = [
            python_bin,
            str(probe_script),
            "--out-json",
            str(summary_path),
            "--out-heartbeat",
            str(heartbeat_path),
        ]
        if as_of:
            probe_cmd.extend(["--as-of", as_of])

        step1_env = {
            **base_env,
            "SUPABASE_URL": worker_env["SUPABASE_URL"],
            "SUPABASE_SERVICE_ROLE_KEY": worker_env["SUPABASE_SERVICE_ROLE_KEY"],
        }
        probe_rc = run_step(probe_cmd, env=step1_env, cwd=repo, log_path=log_path)

        # Step 2: GitHub issue + Discord notification sync (only if step 1 succeeded).
        notify_rc = 0
        if probe_rc == 0:
            notify_cmd = [
                python_bin,
                str(probe_script),
                "--notify-from-summary",
                str(summary_path),
                "--out-heartbeat",
                str(heartbeat_path),
                "--repo",
                repo_slug,
            ]
            if dry_run:
                notify_cmd.append("--dry-run")
            step2_env = dict(base_env)
            for key in PROBE_ENV_NAMES:
                if probe_env.get(key):
                    step2_env[key] = probe_env[key]
            notify_rc = run_step(notify_cmd, env=step2_env, cwd=repo, log_path=log_path)

        # Step 3: Always record the finish heartbeat on non-dry runs (fail-closed on errors).
        if dry_run:
            log("dry run: heartbeat not sent")
        else:
            if probe_rc != 0:
                hb_status = "error"
                hb_error = "job_failed"
                heartbeat_path.write_text(json.dumps(FAILED_HEARTBEAT, sort_keys=True) + "\n", encoding="utf-8")
            elif notify_rc != 0:
                hb_status = "error"
                hb_error = "job_failed"
                if not heartbeat_path.exists():
                    heartbeat_path.write_text(json.dumps(FAILED_HEARTBEAT, sort_keys=True) + "\n", encoding="utf-8")
            else:
                hb_status = "ok"
                hb_error = "none"

            hb_cmd = [
                python_bin,
                str(heartbeat_script),
                "--station",
                "scorecard_release_probe",
                "--status",
                hb_status,
                "--trigger",
                trigger,
                "--summary-json",
                str(heartbeat_path),
                "--error-code",
                hb_error,
            ]
            run_step(hb_cmd, env=step1_env, cwd=repo, log_path=log_path)

        for stale in old_run_dirs(probe_out_dir, now):
            shutil.rmtree(stale, ignore_errors=True)

        if probe_rc != 0:
            return probe_rc
        if notify_rc != 0:
            return notify_rc
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
