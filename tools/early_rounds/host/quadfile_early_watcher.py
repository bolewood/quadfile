#!/usr/bin/env python3
"""Run the isolated early-rounds watcher under the ``quadfile-watcher`` user.

Installed under systemd on ``bolewood-gpu-1`` via
``tools/early_rounds/host/quadfile-early-watcher.service`` and ``.timer``:

    quadfile_early_watcher.py scheduled
    quadfile_early_watcher.py run [--dry-run] [--force] [--school DUKE]

Conventions matching ``tools/scorecard/host/quadfile_scorecard_probe.py``:
- ``QUADFILE_WATCHER_ROOT`` defaults to ``/srv/quadfile-early-watcher``.
- Reads single-token KEY=VALUE secrets from ``<root>/etc/watcher.env``
  (mode 0600, owned by ``quadfile-watcher``), requiring ``OPENROUTER_API_KEY``
  always and ``GH_TOKEN`` for non-dry runs.
- Takes ``<root>/out/.lock`` so scheduled and manual runs never overlap.
- Resets ``<root>/repo`` cleanly to ``origin/main`` before running, executes
  ``<root>/venv/bin/python tools/early_rounds/auto_watch.py`` (zero shell LLM),
  and prunes run directories older than 30 days.

Standard library only. Never prints secret values.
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
import urllib.request
from pathlib import Path
from typing import Mapping, Optional, Sequence

DEFAULT_ROOT = Path("/srv/quadfile-early-watcher")
DEFAULT_REPO_SLUG = "bolewood/quadfile"
REQUIRED_ENV_ALWAYS = ("OPENROUTER_API_KEY",)
ENV_PASSTHROUGH = (
    "OPENROUTER_API_KEY",
    "GH_TOKEN",
    "DISCORD_WEBHOOK_URL",
    "DISCORD_ALERTS_WEBHOOK_URL",
    "QUADFILE_REPO",
    "EARLY_WATCHER_EXTRACT_MODEL",
    "EARLY_WATCHER_JUDGE_MODEL",
    "EARLY_WATCHER_ESCALATE_MODEL",
    "EARLY_WATCHER_MIN_CONFIDENCE",
)
ENV_LINE_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)=(.*)$")
ENV_VALUE_RE = re.compile(r"^[^\s'\"\x00-\x1f\x7f]*$")
RUN_DIR_RE = re.compile(r"^(\d{8}T\d{6}Z)-(schedule|operator)$")
CUTOFF_DATE = dt.date(2027, 1, 1)
LOG_DAYS = 30
SAFE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"


class WrapperError(Exception):
    """Configuration or lock error before watcher execution starts: exit 2."""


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
    """Validate ownership, mode 0600, and single-token KEY=VALUE lines. Never echoes values."""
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


def old_run_dirs(runs_dir: Path, now: dt.datetime, days: int = LOG_DAYS) -> list[Path]:
    cutoff = now.astimezone(dt.timezone.utc) - dt.timedelta(days=days)
    old: list[Path] = []
    for child in sorted(runs_dir.iterdir()) if runs_dir.is_dir() else []:
        match = RUN_DIR_RE.match(child.name)
        if not match or not child.is_dir() or child.is_symlink():
            continue
        started = dt.datetime.strptime(match.group(1), "%Y%m%dT%H%M%SZ").replace(tzinfo=dt.timezone.utc)
        if started < cutoff:
            old.append(child)
    return old


def sync_repo(repo: Path, base_env: Mapping[str, str], log) -> None:
    """Reset watcher's dedicated repo checkout cleanly to origin/main."""
    commands = (
        ["git", "-C", str(repo), "fetch", "--prune", "origin", "main"],
        ["git", "-C", str(repo), "checkout", "-f", "main"],
        ["git", "-C", str(repo), "reset", "--hard", "origin/main"],
        ["git", "-C", str(repo), "clean", "-fd"],
    )
    for cmd in commands:
        proc = subprocess.run(cmd, check=False, capture_output=True, text=True, env=dict(base_env))
        if proc.returncode != 0:
            log(f"warning: {' '.join(cmd[3:])} failed (exit {proc.returncode}); continuing with current checkout")
            return
    rev = subprocess.run(
        ["git", "-C", str(repo), "rev-parse", "--short", "HEAD"],
        check=False,
        capture_output=True,
        text=True,
        env=dict(base_env),
    )
    log(f"repo at origin/main ({rev.stdout.strip()})")


def send_failure_discord(webhook_url: str, message: str) -> None:
    if not webhook_url:
        return
    req = urllib.request.Request(
        webhook_url.strip(),
        data=json.dumps({"content": message[:1900]}).encode("utf-8"),
        method="POST",
        headers={"Content-Type": "application/json", "User-Agent": "QuadfileEarlyWatcher/2.0"},
    )
    with urllib.request.urlopen(req, timeout=15):
        pass


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="mode", required=True)
    sub.add_parser("scheduled", help="Scheduled systemd timer run.")

    run_p = sub.add_parser("run", help="Manual operator run.")
    run_p.add_argument("--dry-run", action="store_true", help="Discover and extract without touching git/GitHub/Discord.")
    run_p.add_argument("--force", action="store_true", help="Ignore seasonal cutoff date.")
    run_p.add_argument("--skip-git-update", action="store_true", help="Do not reset repo to origin/main before running.")
    run_p.add_argument("--school", action="append", default=[], help="Optional school_id filter (repeatable).")
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    dry_run = bool(getattr(args, "dry_run", False))
    force = bool(getattr(args, "force", False))
    skip_git_update = bool(getattr(args, "skip_git_update", False))
    school_filter = list(getattr(args, "school", []) or ())
    trigger = "schedule" if args.mode == "scheduled" else "operator"

    if not force and dt.date.today() >= CUTOFF_DATE:
        print(f"quadfile-early-watcher: past {CUTOFF_DATE.isoformat()} cutoff; exiting")
        return 0

    root = Path(os.environ.get("QUADFILE_WATCHER_ROOT") or DEFAULT_ROOT)
    repo = root / "repo"
    out_dir = root / "out"
    runs_dir = out_dir / "runs"
    env_path = root / "etc" / "watcher.env"
    required = REQUIRED_ENV_ALWAYS if dry_run else (*REQUIRED_ENV_ALWAYS, "GH_TOKEN")

    try:
        env_values = validate_env_file(env_path, required=required)
    except WrapperError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    out_dir.mkdir(parents=True, exist_ok=True)
    runs_dir.mkdir(parents=True, exist_ok=True)

    lock_path = out_dir / ".lock"
    try:
        lock_file = open(lock_path, "a+")
    except OSError as exc:
        print(f"ERROR: cannot open {lock_path}: {exc.strerror or exc}", file=sys.stderr)
        return 2

    with lock_file:
        try:
            fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("ERROR: another quadfile-early-watcher run holds .lock", file=sys.stderr)
            return 2

        now = dt.datetime.now(dt.timezone.utc)
        run_dir = runs_dir / f"{now.strftime('%Y%m%dT%H%M%SZ')}-{trigger}"
        run_dir.mkdir(parents=True, exist_ok=False)
        log_path = run_dir / "watcher.log"

        def log(msg: str) -> None:
            line = f"[early-watcher] {msg}\n"
            with open(log_path, "a", encoding="utf-8") as fh:
                fh.write(line)
            sys.stdout.write(line)
            sys.stdout.flush()

        base_env = clean_environment(os.environ, root)
        if not skip_git_update:
            sync_repo(repo, base_env, log)

        venv_python = root / "venv" / "bin" / "python"
        python_bin = str(venv_python) if venv_python.exists() else (sys.executable or "/usr/bin/python3")
        script_path = repo / "tools" / "early_rounds" / "auto_watch.py"
        cmd = [python_bin, str(script_path), "--repo", str(repo), "--out-dir", str(run_dir)]
        if dry_run:
            cmd.append("--dry-run")
        for sid in school_filter:
            cmd.extend(["--school", sid])

        child_env = dict(base_env)
        for key in ENV_PASSTHROUGH:
            if env_values.get(key):
                child_env[key] = env_values[key]
        child_env.setdefault("QUADFILE_REPO", DEFAULT_REPO_SLUG)

        with open(log_path, "a", encoding="utf-8") as fh:
            proc = subprocess.run(
                cmd,
                check=False,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                env=child_env,
                cwd=str(repo),
            )
            if proc.stdout:
                fh.write(proc.stdout)
                sys.stdout.write(proc.stdout)
                sys.stdout.flush()

        if proc.returncode != 0 and not dry_run:
            webhook = env_values.get("DISCORD_WEBHOOK_URL") or env_values.get("DISCORD_ALERTS_WEBHOOK_URL") or ""
            try:
                send_failure_discord(
                    webhook,
                    f"Quadfile Early Watcher failed (exit {proc.returncode}). Check {log_path} on bolewood-gpu-1.",
                )
            except Exception as exc:
                log(f"warning: failed to send Discord error alert: {type(exc).__name__}")

        for stale in old_run_dirs(runs_dir, now):
            shutil.rmtree(stale, ignore_errors=True)

        return proc.returncode


if __name__ == "__main__":
    raise SystemExit(main())
