#!/usr/bin/env python3
"""Run one bounded extraction batch in Docker on an owned machine (#574).

Runs as the ``quadfile`` system user, from the systemd timer or by hand:

    quadfile_worker.py scheduled            # the daily drain (systemd timer)
    quadfile_worker.py run -- --limit 5     # an operator batch; worker arguments after --
    quadfile_worker.py build                # update the checkout and build the image only

Each batch:

1. takes a file lock, so two batches never start on one machine;
2. refuses a dirty checkout, then moves it to the latest ``origin/main``;
3. builds the image when its tag (a hash of the Dockerfile, the lock file and
   ``.python-version``) is missing, then removes older hash-tagged images;
4. records an ``extraction_worker`` heartbeat, runs ``worker.py`` in
   ``docker run --rm`` with the checkout mounted read-only, and records the
   finish heartbeat from its summary;
5. keeps ``out/<run>/{summary.json,worker.log}`` for 30 days.

The worker itself takes the single-bulk-reader lease and the database memory
wait (``db_guards.py``); this wrapper never turns them off. Standard library
only: it runs on the host's own Python, outside the image. A change to this
file takes effect on the run after the one that fetched it.

Never prints secrets: the env file is checked by variable name only.
"""

from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import hashlib
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import json
from pathlib import Path
from typing import Callable, Optional, Sequence

DEFAULT_ROOT = Path("/srv/quadfile")
IMAGE_REPO = "quadfile-worker"
TAG_RE = re.compile(r"^[0-9a-f]{12}$")
RUN_DIR_RE = re.compile(r"^(\d{8}T\d{6}Z)-(schedule|operator)$")
TAG_INPUTS = (
    "tools/extraction_worker/host/Dockerfile",
    "tools/extraction_worker/requirements.lock",
    ".python-version",
)
SAMPLE_PDF = "schemas/templates/cds_2025-26_template.pdf"
REQUIRED_ENV_NAMES = ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY")
# Options this wrapper sets itself; an operator may not pass them, or any
# abbreviation argparse would accept for them.
WRAPPER_OPTIONS = (
    "--env",
    "--summary-json",
    "--trigger",
    "--run-url",
    "--no-bulk-reader-lease",
)
# The daily drain. The runner's schedule takes 5 documents; this machine is
# about three times faster and has no 120-minute job cap.
SCHEDULED_ARGS = (
    "--limit",
    "25",
    "--deadline-minutes",
    "100",
    "--reconcile-pending",
    "--seed-projection-metadata",
)
LOG_DAYS = 30
CONTAINER_MEMORY = "12g"
CONTAINER_CPUS = "12"
CONTAINER_ENV = "/run/secrets/worker.env"
EMPTY_HEARTBEAT = {"extracted": 0, "failed": 0, "pending_remaining": 0, "stopped_reason": "error"}


class WrapperError(Exception):
    """A refusal before any batch work starts: exit 2."""


# --- pure helpers (unit-tested) ---------------------------------------------


def image_tag(repo: Path) -> str:
    """12 hex characters of a hash over the files that define the image."""
    digest = hashlib.sha256()
    for rel in TAG_INPUTS:
        data = (repo / rel).read_bytes()
        digest.update(f"{rel}\0{len(data)}\0".encode())
        digest.update(data)
    return digest.hexdigest()[:12]


def image_name(tag: str) -> str:
    return f"{IMAGE_REPO}:{tag}"


def check_operator_args(args: Sequence[str]) -> None:
    for token in args:
        if not token.startswith("--") or token == "--":
            continue
        name = token.split("=", 1)[0]
        for option in WRAPPER_OPTIONS:
            if option.startswith(name):
                raise WrapperError(f"the wrapper sets {name} itself; leave it out")


def worker_args(trigger: str, extra: Sequence[str]) -> list[str]:
    """The arguments passed to worker.py inside the container."""
    if trigger == "schedule":
        if extra:
            raise WrapperError("the scheduled drain takes no worker arguments")
        chosen = list(SCHEDULED_ARGS)
    elif trigger == "operator":
        if not extra:
            raise WrapperError("pass worker arguments after --, for example: run -- --limit 5")
        check_operator_args(extra)
        chosen = list(extra)
    else:
        raise WrapperError(f"unknown trigger {trigger!r}")
    return [
        "--env",
        CONTAINER_ENV,
        "--trigger",
        trigger,
        "--summary-json",
        "/out/summary.json",
        *chosen,
    ]


def check_env_file(path: Path, *, euid: Optional[int] = None) -> None:
    """Owner-only, required names present, no quoted values. Names only in errors."""
    try:
        info = path.stat()
    except FileNotFoundError:
        raise WrapperError(f"env file {path} is missing") from None
    euid = os.geteuid() if euid is None else euid
    if info.st_uid != euid:
        raise WrapperError(f"env file {path} must be owned by the user running this wrapper")
    if stat.S_IMODE(info.st_mode) & 0o077:
        raise WrapperError(f"env file {path} must be mode 600")
    names: set[str] = set()
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        name = name.strip()
        names.add(name)
        # docker --env-file passes quotes through as part of the value.
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            raise WrapperError(f"{name} in {path} is quoted; write it without quotes")
    missing = [name for name in REQUIRED_ENV_NAMES if name not in names]
    if missing:
        raise WrapperError(f"env file {path} lacks {', '.join(missing)}")


def run_id(now: dt.datetime, trigger: str) -> str:
    return f"{now.astimezone(dt.timezone.utc):%Y%m%dT%H%M%SZ}-{trigger}"


def worker_command(
    *, tag: str, name: str, repo: Path, env_file: Path, run_dir: Path, host_label: str, args: Sequence[str]
) -> list[str]:
    return [
        "docker",
        "run",
        "--rm",
        "--name",
        name,
        "--memory",
        CONTAINER_MEMORY,
        "--cpus",
        CONTAINER_CPUS,
        "--security-opt",
        "no-new-privileges",
        # revalidate_notify reads its two values from the environment; the
        # worker reads the database pair from the same file mounted below.
        "--env-file",
        str(env_file),
        "-e",
        f"QUADFILE_WORKER_HOST_LABEL={host_label}",
        "-v",
        f"{env_file}:{CONTAINER_ENV}:ro",
        "-v",
        f"{repo}:/repo:ro",
        "-v",
        f"{run_dir}:/out",
        image_name(tag),
        "python",
        "/repo/tools/extraction_worker/worker.py",
        *args,
    ]


def heartbeat_command(
    *, tag: str, repo: Path, env_file: Path, status: str, trigger: str,
    run_dir: Optional[Path] = None, error_code: str = "none",
) -> list[str]:
    command = [
        "docker",
        "run",
        "--rm",
        "--security-opt",
        "no-new-privileges",
        "-v",
        f"{env_file}:{CONTAINER_ENV}:ro",
        "-v",
        f"{repo}:/repo:ro",
    ]
    if run_dir is not None:
        command += ["-v", f"{run_dir}:/out:ro"]
    command += [
        image_name(tag),
        "python",
        "/repo/tools/ops/record_heartbeat.py",
        "--env",
        CONTAINER_ENV,
        "--station",
        "extraction_worker",
        "--status",
        status,
        "--trigger",
        trigger,
        "--error-code",
        error_code,
    ]
    if run_dir is not None:
        command += ["--summary-json", "/out/heartbeat.json"]
    return command


def heartbeat_summary(summary_path: Path) -> dict:
    """The four fields the ops workflow sends, read from the worker summary."""
    try:
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return dict(EMPTY_HEARTBEAT)
    if not isinstance(summary, dict):
        return dict(EMPTY_HEARTBEAT)
    return {
        "extracted": summary.get("extracted", 0),
        "failed": summary.get("failed", 0),
        "pending_remaining": summary.get("pending_remaining", 0),
        "stopped_reason": summary.get("stopped_reason", "error"),
    }


def old_run_dirs(out_dir: Path, now: dt.datetime, days: int = LOG_DAYS) -> list[Path]:
    cutoff = now.astimezone(dt.timezone.utc) - dt.timedelta(days=days)
    old = []
    for child in sorted(out_dir.iterdir()) if out_dir.is_dir() else []:
        match = RUN_DIR_RE.match(child.name)
        if not match or not child.is_dir() or child.is_symlink():
            continue
        started = dt.datetime.strptime(match.group(1), "%Y%m%dT%H%M%SZ").replace(tzinfo=dt.timezone.utc)
        if started < cutoff:
            old.append(child)
    return old


def stale_image_tags(tags: Sequence[str], keep: str) -> list[str]:
    """Hash tags other than the current one. Other tags are left alone."""
    return [tag for tag in tags if TAG_RE.match(tag) and tag != keep]


# --- side effects -------------------------------------------------------------


class Shell:
    """Every command the wrapper runs. Tests replace it."""

    def run(self, command: Sequence[str], *, capture: bool = False, env: Optional[dict] = None) -> subprocess.CompletedProcess:
        return subprocess.run(
            list(command),
            check=False,
            text=True,
            capture_output=capture,
            env=env,
        )

    def stream(self, command: Sequence[str], log_path: Path) -> int:
        """Run, copying output to the log file and to stdout (journald)."""
        with open(log_path, "a", encoding="utf-8") as log:
            process = subprocess.Popen(
                list(command), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True
            )
            assert process.stdout is not None
            for line in process.stdout:
                log.write(line)
                log.flush()
                sys.stdout.write(line)
                sys.stdout.flush()
            return process.wait()


def say(message: str) -> None:
    print(f"quadfile-worker: {message}", flush=True)


def update_checkout(shell: Shell, repo: Path) -> str:
    status = shell.run(["git", "-C", str(repo), "status", "--porcelain"], capture=True)
    if status.returncode != 0:
        raise WrapperError(f"git status failed in {repo}")
    if status.stdout.strip():
        raise WrapperError(f"the checkout in {repo} has local changes; refusing to run")
    for command in (
        ["git", "-C", str(repo), "fetch", "--quiet", "origin", "main"],
        ["git", "-C", str(repo), "checkout", "--quiet", "--detach", "FETCH_HEAD"],
    ):
        if shell.run(command).returncode != 0:
            raise WrapperError(f"{' '.join(command[3:5])} failed in {repo}")
    head = shell.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture=True)
    return head.stdout.strip()


def build_context(repo: Path, into: Path) -> None:
    host = repo / "tools/extraction_worker/host"
    shutil.copy2(host / "Dockerfile", into / "Dockerfile")
    shutil.copy2(host / "warmup.py", into / "warmup.py")
    shutil.copy2(repo / "tools/extraction_worker/requirements.lock", into / "requirements.lock")
    shutil.copy2(repo / SAMPLE_PDF, into / "sample.pdf")
    shutil.copytree(
        repo / "tools/extraction_worker",
        into / "repo/tools/extraction_worker",
        ignore=shutil.ignore_patterns("__pycache__", "host"),
    )
    (into / "repo/schemas").mkdir(parents=True)
    for schema in sorted((repo / "schemas").glob("cds_schema_*.json")):
        shutil.copy2(schema, into / "repo/schemas" / schema.name)


def ensure_image(shell: Shell, repo: Path, work_dir: Path, tag: str) -> None:
    if shell.run(["docker", "image", "inspect", image_name(tag)], capture=True).returncode == 0:
        return
    say(f"building {image_name(tag)} (about 10 minutes)")
    with tempfile.TemporaryDirectory(dir=work_dir, prefix="build-") as tmp:
        context = Path(tmp)
        build_context(repo, context)
        # The legacy builder: the host's docker.io package ships without buildx.
        env = dict(os.environ, DOCKER_BUILDKIT="0")
        built = shell.run(["docker", "build", "--pull=false", "-t", image_name(tag), str(context)], env=env)
    if built.returncode != 0:
        raise WrapperError(f"docker build of {image_name(tag)} failed")
    listed = shell.run(["docker", "image", "ls", IMAGE_REPO, "--format", "{{.Tag}}"], capture=True)
    for old in stale_image_tags(listed.stdout.split(), keep=tag):
        shell.run(["docker", "image", "rm", image_name(old)])
    shell.run(["docker", "image", "prune", "--force"])


class _Interrupted:
    """Remember SIGTERM/SIGINT while the container runs; docker forwards it."""

    def __init__(self) -> None:
        self.signal: Optional[int] = None

    def __call__(self, signum, _frame) -> None:
        self.signal = signum


def run_batch(
    *, shell: Shell, root: Path, trigger: str, extra: Sequence[str], host_label: str,
    now: Callable[[], dt.datetime],
) -> int:
    repo, out_dir, env_file = root / "repo", root / "out", root / "etc/worker.env"
    args = worker_args(trigger, extra)
    check_env_file(env_file)
    head = update_checkout(shell, repo)
    tag = image_tag(repo)
    ensure_image(shell, repo, out_dir, tag)

    started = now()
    for old in old_run_dirs(out_dir, started):
        shutil.rmtree(old, ignore_errors=True)
    name = run_id(started, trigger)
    run_dir = out_dir / name
    run_dir.mkdir(mode=0o750)
    say(f"run {name}: main {head[:12]}, image {image_name(tag)}")

    common = dict(tag=tag, repo=repo, env_file=env_file, trigger=trigger)
    shell.run(heartbeat_command(status="running", **common))
    interrupted = _Interrupted()
    previous = {sig: signal.signal(sig, interrupted) for sig in (signal.SIGTERM, signal.SIGINT)}
    try:
        try:
            code = shell.stream(
                worker_command(
                    tag=tag, name=f"quadfile-worker-{name.lower()}", repo=repo, env_file=env_file,
                    run_dir=run_dir, host_label=host_label, args=args,
                ),
                run_dir / "worker.log",
            )
        except OSError as exc:
            say(f"could not start docker: {exc.strerror}")
            code = 127
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)
    (run_dir / "heartbeat.json").write_text(
        json.dumps(heartbeat_summary(run_dir / "summary.json")) + "\n", encoding="utf-8"
    )
    failed = code != 0 or interrupted.signal is not None
    shell.run(
        heartbeat_command(
            status="error" if failed else "ok",
            error_code="job_failed" if failed else "none",
            run_dir=run_dir,
            **common,
        )
    )
    say(f"run {name} finished with exit code {code}")
    if interrupted.signal is not None and code == 0:
        return 128 + interrupted.signal
    return code


def main(
    argv: Optional[Sequence[str]] = None,
    *,
    shell: Optional[Shell] = None,
    now: Callable[[], dt.datetime] = lambda: dt.datetime.now(dt.timezone.utc),
) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(os.environ.get("QUADFILE_ROOT") or DEFAULT_ROOT),
        help="Holds repo/, out/ and etc/worker.env (default /srv/quadfile).",
    )
    parser.add_argument(
        "--host-label",
        default=os.environ.get("QUADFILE_WORKER_HOST_LABEL") or "owned",
        help="Recorded in the lease holder; keep machine names out of it.",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("scheduled", help="The daily drain.")
    run_parser = commands.add_parser("run", help="An operator batch; worker arguments after --.")
    run_parser.add_argument("worker_args", nargs=argparse.REMAINDER)
    commands.add_parser("build", help="Update the checkout and build the image; no batch.")
    options = parser.parse_args(argv)
    shell = shell or Shell()

    out_dir = options.root / "out"
    try:
        lock = open(out_dir / ".lock", "w")
    except OSError as exc:
        say(f"cannot open the lock file in {out_dir}: {exc.strerror}")
        return 2
    with lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            say("another batch is running on this machine; nothing to do")
            return 0 if options.command == "scheduled" else 1
        try:
            if options.command == "build":
                update_checkout(shell, options.root / "repo")
                ensure_image(shell, options.root / "repo", out_dir, image_tag(options.root / "repo"))
                return 0
            extra = list(options.worker_args or []) if options.command == "run" else []
            if extra[:1] == ["--"]:
                extra = extra[1:]
            return run_batch(
                shell=shell,
                root=options.root,
                trigger="schedule" if options.command == "scheduled" else "operator",
                extra=extra,
                host_label=options.host_label,
                now=now,
            )
        except WrapperError as exc:
            say(str(exc))
            return 2


if __name__ == "__main__":
    sys.exit(main())
