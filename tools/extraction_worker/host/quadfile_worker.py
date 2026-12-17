#!/usr/bin/env python3
"""Run one bounded extraction batch in Docker on an owned machine (#574).

Runs as the ``quadfile`` system user, from the systemd timer or by hand:

    quadfile_worker.py scheduled            # the drain, every 4 hours (systemd timer)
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
import threading
import time
import json
from pathlib import Path
from typing import Callable, Mapping, Optional, Sequence

DEFAULT_ROOT = Path("/srv/quadfile")
# "local/": built here, never pushed to any registry.
IMAGE_REPO = "local/quadfile-worker"
TAG_RE = re.compile(r"^[0-9a-f]{12}$")
RUN_DIR_RE = re.compile(r"^(\d{8}T\d{6}Z)-(schedule|operator)$")
SAMPLE_PDF = "schemas/templates/cds_2025-26_template.pdf"
# Everything that decides what the image holds. Code is mounted at run time,
# so it is not here; a code change that needs a new model must also change
# the Dockerfile (a comment will do) to get a new image.
TAG_INPUTS = (
    "tools/extraction_worker/host/Dockerfile",
    "tools/extraction_worker/host/warmup.py",
    "tools/extraction_worker/requirements.lock",
    ".python-version",
    SAMPLE_PDF,
)
REQUIRED_ENV_NAMES = ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY")
# revalidate_notify reads these from the environment. They are the only
# values put in the container's environment; the worker reads the database
# pair from the mounted file.
ENVIRONMENT_NAMES = ("QUADFILE_REVALIDATE_URL", "REVALIDATE_SECRET")
ENV_LINE_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)=(.*)$")
# Values are single tokens (URLs, keys): no whitespace, quotes or control
# characters. Docker would pass quotes on as part of the value.
ENV_VALUE_RE = re.compile(r"^[^\s'\"\x00-\x1f\x7f]*$")
CONTAINER_LABEL = "org.quadfile.worker=batch"
STOP_SECONDS = 60
# Options this wrapper sets itself; an operator may not pass them, or any
# abbreviation argparse would accept for them.
WRAPPER_OPTIONS = (
    "--env",
    "--summary-json",
    "--trigger",
    "--run-url",
    "--no-bulk-reader-lease",
)
# The drain, every 4 hours (the systemd timer). The runner's daily schedule
# takes 5 documents; this machine is about three times faster and has no
# 120-minute job cap.
SCHEDULED_ARGS = (
    "--limit",
    "25",
    "--deadline-minutes",
    "100",
    "--reconcile-pending",
)
# --seed-projection-metadata upserts every field definition, alias and
# equivalence (about 8,700 rows) whether or not they changed. Once a day is
# enough: only the batch that starts in this UTC hour (the 08:17 one) seeds.
# A day whose 08:17 batch is missed does not seed.
SEED_HOUR_UTC = 8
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


HOST_LABEL_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")


SAFE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"


def clean_environment(environ: Mapping[str, str], root: Path) -> dict[str, str]:
    """The environment git and docker get, whoever started the wrapper.

    HOME is the root, so git and docker read quadfile's own configuration,
    never a caller's ~/.gitconfig or ~/.docker/config.json; GIT_* and DOCKER_*
    (DOCKER_HOST, GIT_DIR, ...) are dropped; PATH is fixed. Locale and time
    zone pass. The revalidation values are added per command from the env
    file, not taken from here.
    """
    kept = {
        name: value for name, value in environ.items()
        if name in ("LANG", "TZ") or name.startswith("LC_")
    }
    return {**kept, "HOME": str(root), "PATH": SAFE_PATH}


def check_invocation(root: Path, host_label: str, environ: Mapping[str, str]) -> None:
    """Refuse what would let a sudo caller steer a batch.

    An operator runs batches through sudo as quadfile (README, "Operator
    batches through sudo"), and quadfile can run Docker. The sudoers rule
    pins the command to `run -- ...` and `build`; this is the second check.
    Under sudo the root must be the default, so the checkout, the image built
    from it, the env file and the mounts are the ones the service uses. The
    worker arguments go to worker.py inside the container, after the image
    name, so they cannot add Docker options.
    """
    if not HOST_LABEL_RE.fullmatch(host_label):
        raise WrapperError("the host label must be 1-32 lowercase letters, digits or hyphens")
    if environ.get("SUDO_USER") and root != DEFAULT_ROOT.resolve():
        raise WrapperError(f"under sudo the root must be {DEFAULT_ROOT}")


def check_operator_args(args: Sequence[str]) -> None:
    for token in args:
        if not token.startswith("--") or token == "--":
            continue
        name = token.split("=", 1)[0]
        for option in WRAPPER_OPTIONS:
            if option.startswith(name):
                raise WrapperError(f"the wrapper sets {name} itself; leave it out")


def worker_args(trigger: str, extra: Sequence[str], *, seed: bool = False) -> list[str]:
    """The arguments passed to worker.py inside the container. ``seed`` adds
    --seed-projection-metadata to a scheduled batch."""
    if trigger == "schedule":
        if extra:
            raise WrapperError("the scheduled drain takes no worker arguments")
        chosen = list(SCHEDULED_ARGS) + (["--seed-projection-metadata"] if seed else [])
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


def check_env_file(path: Path, *, euid: Optional[int] = None) -> dict[str, str]:
    """Check the env file and return the ENVIRONMENT_NAMES values it sets.

    Regular file, owned by the user running the wrapper, mode exactly 600;
    every line ``NAME=value`` with no spaces around the name or the value and
    no quotes; the required names set and not empty. Errors name variables
    and line numbers, never values.
    """
    try:
        info = path.stat()
        if not stat.S_ISREG(info.st_mode):
            raise WrapperError(f"env file {path} is not a regular file")
        euid = os.geteuid() if euid is None else euid
        if info.st_uid != euid:
            raise WrapperError(f"env file {path} must be owned by the user running this wrapper")
        if stat.S_IMODE(info.st_mode) != 0o600:
            raise WrapperError(f"env file {path} must be mode 600")
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        raise WrapperError(f"env file {path} is missing") from None
    except (OSError, UnicodeDecodeError) as exc:
        raise WrapperError(f"env file {path} cannot be read ({type(exc).__name__})") from None
    values: dict[str, str] = {}
    for number, line in enumerate(text.splitlines(), start=1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        match = ENV_LINE_RE.match(line)
        if not match:
            raise WrapperError(f"env file {path} line {number} is not NAME=value")
        name, value = match.groups()
        if not ENV_VALUE_RE.match(value):
            raise WrapperError(
                f"{name} in {path} has spaces, quotes or control characters; write the bare value"
            )
        values[name] = value
    missing = [name for name in REQUIRED_ENV_NAMES if not values.get(name)]
    if missing:
        raise WrapperError(f"env file {path} lacks {', '.join(missing)}")
    return {name: values[name] for name in ENVIRONMENT_NAMES if values.get(name)}


def run_id(now: dt.datetime, trigger: str) -> str:
    return f"{now.astimezone(dt.timezone.utc):%Y%m%dT%H%M%SZ}-{trigger}"


def container_user() -> str:
    """Run containers as the wrapper's user: it can read the 600 env file and
    owns what the worker writes to out/."""
    return f"{os.getuid()}:{os.getgid()}"


def worker_command(
    *, tag: str, name: str, repo: Path, env_file: Path, run_dir: Path, host_label: str,
    args: Sequence[str], passed_names: Sequence[str] = (), user: str = "",
) -> list[str]:
    command = [
        "docker",
        "run",
        "--rm",
        "--name",
        name,
        "--label",
        CONTAINER_LABEL,
        "--user",
        user or container_user(),
        "--memory",
        CONTAINER_MEMORY,
        "--cpus",
        CONTAINER_CPUS,
        "--security-opt",
        "no-new-privileges",
        "-e",
        f"QUADFILE_WORKER_HOST_LABEL={host_label}",
    ]
    # "-e NAME" with no value: Docker copies it from the CLI's environment,
    # so the value never appears in the command line.
    for passed in passed_names:
        command += ["-e", passed]
    return command + [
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
    run_dir: Optional[Path] = None, error_code: str = "none", user: str = "",
) -> list[str]:
    command = [
        "docker",
        "run",
        "--rm",
        "--label",
        CONTAINER_LABEL,
        "--user",
        user or container_user(),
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
    """Public counts for both host runs and the GitHub manual fallback."""
    try:
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return dict(EMPTY_HEARTBEAT)
    if not isinstance(summary, dict):
        return dict(EMPTY_HEARTBEAT)
    heartbeat = {
        "extracted": summary.get("extracted", 0),
        "failed": summary.get("failed", 0),
        "pending_remaining": summary.get("pending_remaining", 0),
        "stopped_reason": summary.get("stopped_reason", "error"),
    }
    # The ledger and existing readers count holds inside failed. Publish the
    # subset separately, leaving it unknown for older or inconsistent reports.
    held = summary.get("held_count")
    if type(held) is int and type(heartbeat["failed"]) is int and 0 <= held <= heartbeat["failed"]:
        heartbeat["held_count"] = held
    return heartbeat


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
    """Every command the wrapper runs. Tests replace it.

    Commands get ``env`` (main passes clean_environment) and run from ``cwd``.
    """

    def __init__(self, env: Optional[dict] = None, cwd: Optional[Path] = None):
        self.env = env
        self.cwd = cwd

    def environment(self, **extra: str) -> dict:
        return {**(os.environ if self.env is None else self.env), **extra}

    def run(self, command: Sequence[str], *, capture: bool = False, env: Optional[dict] = None) -> subprocess.CompletedProcess:
        return subprocess.run(
            list(command),
            check=False,
            text=True,
            capture_output=capture,
            env=self.env if env is None else env,
            cwd=self.cwd,
        )

    def stream(
        self, command: Sequence[str], log_path: Path, *, env: Optional[dict] = None,
        stop_requested: Callable[[], bool] = lambda: False,
        stop_command: Optional[Sequence[str]] = None,
    ) -> int:
        """Run, copying output to the log file and to stdout (journald).

        Once ``stop_requested()`` is true, runs ``stop_command`` from this
        loop (never from a signal handler), again after 5 s if it failed
        (the container may not exist yet) or after STOP_SECONDS + 15 s if the
        process is still running.
        """
        with open(log_path, "a", encoding="utf-8") as log:
            process = subprocess.Popen(
                list(command), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                encoding="utf-8", errors="replace", env=self.env if env is None else env, cwd=self.cwd,
            )
            self.process = process

            def copy() -> None:
                assert process.stdout is not None
                for line in process.stdout:
                    log.write(line)
                    log.flush()
                    sys.stdout.write(line)
                    sys.stdout.flush()

            reader = threading.Thread(target=copy, daemon=True)
            reader.start()
            next_stop = 0.0
            while True:
                try:
                    code = process.wait(timeout=1)
                    break
                except subprocess.TimeoutExpired:
                    pass
                if stop_command and stop_requested() and time.monotonic() >= next_stop:
                    stopped = self.run(stop_command, capture=True).returncode == 0
                    next_stop = time.monotonic() + (STOP_SECONDS + 15 if stopped else 5)
            reader.join(timeout=10)
            if process.stdout is not None:
                process.stdout.close()
            return code


def say(message: str) -> None:
    print(f"quadfile_worker: {message}", flush=True)


# The branch the machine deploys. It comes from the unit's environment
# (root-owned), never from the repo, so a commit cannot change what is
# deployed: the operator points it at a protected branch.
DEPLOY_REF_VARIABLE = "QUADFILE_DEPLOY_REF"
DEPLOY_REF_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,99}")


def deploy_ref(environ: Mapping[str, str]) -> str:
    ref = (environ.get(DEPLOY_REF_VARIABLE) or "main").strip()
    if not DEPLOY_REF_PATTERN.fullmatch(ref) or ".." in ref or ref.endswith((".lock", "/")):
        raise WrapperError(f"{DEPLOY_REF_VARIABLE}={ref!r} is not a plain branch name")
    return ref


def update_checkout(shell: Shell, repo: Path, ref: str = "main") -> str:
    status = shell.run(["git", "-C", str(repo), "status", "--porcelain"], capture=True)
    if status.returncode != 0:
        raise WrapperError(f"git status failed in {repo}")
    if status.stdout.strip():
        raise WrapperError(f"the checkout in {repo} has local changes; refusing to run")
    for command in (
        ["git", "-C", str(repo), "fetch", "--quiet", "origin", f"refs/heads/{ref}"],
        ["git", "-C", str(repo), "checkout", "--quiet", "--detach", "FETCH_HEAD"],
    ):
        if shell.run(command).returncode != 0:
            raise WrapperError(f"{' '.join(command[3:5])} failed in {repo}")
    head = shell.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture=True)
    return head.stdout.strip()


def build_context(repo: Path, into: Path) -> None:
    """Only what the build needs: no stray or ignored files end up in a layer."""
    host = repo / "tools/extraction_worker/host"
    shutil.copy2(host / "Dockerfile", into / "Dockerfile")
    shutil.copy2(host / "warmup.py", into / "warmup.py")
    shutil.copy2(repo / "tools/extraction_worker/requirements.lock", into / "requirements.lock")
    shutil.copy2(repo / SAMPLE_PDF, into / "sample.pdf")
    code = into / "repo/tools/extraction_worker"
    code.mkdir(parents=True)
    for module in sorted((repo / "tools/extraction_worker").glob("*.py")):
        if not module.name.startswith("test_"):
            shutil.copy2(module, code / module.name)
    (into / "repo/schemas").mkdir(parents=True)
    for schema in sorted((repo / "schemas").glob("cds_schema_*.json")):
        shutil.copy2(schema, into / "repo/schemas" / schema.name)


def ensure_image(shell: Shell, repo: Path, work_dir: Path, tag: str) -> None:
    if shell.run(["docker", "image", "inspect", image_name(tag)], capture=True).returncode == 0:
        return
    # Build folders a killed batch left behind (we hold the lock).
    for stale in work_dir.glob("build-*"):
        shutil.rmtree(stale, ignore_errors=True)
    say(f"building {image_name(tag)} (about 10 minutes)")
    with tempfile.TemporaryDirectory(dir=work_dir, prefix="build-") as tmp:
        context = Path(tmp)
        build_context(repo, context)
        # The legacy builder: the host's docker.io package ships without buildx.
        env = shell.environment(DOCKER_BUILDKIT="0")
        built = shell.run(["docker", "build", "--pull=false", "-t", image_name(tag), str(context)], env=env)
    if built.returncode != 0:
        raise WrapperError(f"docker build of {image_name(tag)} failed")
    listed = shell.run(["docker", "image", "ls", IMAGE_REPO, "--format", "{{.Tag}}"], capture=True)
    for old in stale_image_tags(listed.stdout.split(), keep=tag):
        shell.run(["docker", "image", "rm", image_name(old)])


def stop_leftover_containers(shell: Shell) -> None:
    """Stop batch containers a killed wrapper left behind. We hold the lock,
    so any running container with our label is an orphan."""
    listed = shell.run(["docker", "ps", "-q", "--filter", f"label={CONTAINER_LABEL}"], capture=True)
    ids = listed.stdout.split()
    if ids:
        say(f"stopping {len(ids)} container(s) left by an earlier batch")
        shell.run(["docker", "stop", "--time", str(STOP_SECONDS), *ids])


class Interrupted:
    """Records SIGTERM/SIGINT for the whole command; does nothing else.

    A step in progress (git, a build, a heartbeat) finishes; no worker starts
    after the signal. While the worker runs, Shell.stream sees the flag and
    runs ``docker stop``: the container runs under dockerd, not in this
    process tree, so killing the docker CLI would leave it running. The
    worker gets SIGTERM, releases its lease, and the finish heartbeat says
    error.
    """

    def __init__(self) -> None:
        self.signal: Optional[int] = None

    def __call__(self, signum, _frame) -> None:
        self.signal = signum

    def __bool__(self) -> bool:
        return self.signal is not None


def run_batch(
    *, shell: Shell, root: Path, trigger: str, extra: Sequence[str], host_label: str,
    now: Callable[[], dt.datetime], interrupted: Interrupted, ref: str = "main",
) -> int:
    repo, out_dir, env_file = root / "repo", root / "out", root / "etc/worker.env"
    args = worker_args(trigger, extra, seed=now().astimezone(dt.timezone.utc).hour == SEED_HOUR_UTC)
    passed = check_env_file(env_file)
    head = update_checkout(shell, repo, ref)
    tag = image_tag(repo)
    ensure_image(shell, repo, out_dir, tag)
    stop_leftover_containers(shell)
    if interrupted:
        say("stopped before the batch started")
        return 128 + interrupted.signal

    started = now()
    for old in old_run_dirs(out_dir, started):
        shutil.rmtree(old, ignore_errors=True)
    name = run_id(started, trigger)
    run_dir = out_dir / name
    run_dir.mkdir(mode=0o750)
    say(f"run {name}: {ref} {head[:12]}, image {image_name(tag)}")

    common = dict(tag=tag, repo=repo, env_file=env_file, trigger=trigger)
    shell.run(heartbeat_command(status="running", **common))
    container = f"qf-batch-{name.lower()}"
    try:
        code = shell.stream(
            worker_command(
                tag=tag, name=container, repo=repo, env_file=env_file, run_dir=run_dir,
                host_label=host_label, args=args, passed_names=sorted(passed),
            ),
            run_dir / "worker.log",
            env=shell.environment(**passed),
            stop_requested=lambda: bool(interrupted),
            stop_command=["docker", "stop", "--time", str(STOP_SECONDS), container],
        )
    except OSError as exc:
        say(f"could not start docker: {exc.strerror}")
        code = 127
    (run_dir / "heartbeat.json").write_text(
        json.dumps(heartbeat_summary(run_dir / "summary.json")) + "\n", encoding="utf-8"
    )
    failed = code != 0 or bool(interrupted)
    shell.run(
        heartbeat_command(
            status="error" if failed else "ok",
            error_code="job_failed" if failed else "none",
            run_dir=run_dir,
            **common,
        )
    )
    say(f"run {name} finished with exit code {code}")
    if interrupted and code == 0:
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
    commands.add_parser("scheduled", help="The drain the timer runs every 4 hours.")
    run_parser = commands.add_parser("run", help="An operator batch; worker arguments after --.")
    run_parser.add_argument("worker_args", nargs=argparse.REMAINDER)
    commands.add_parser("build", help="Update the checkout and build the image; no batch.")
    options = parser.parse_args(argv)
    options.root = options.root.resolve()
    try:
        check_invocation(options.root, options.host_label, os.environ)
        ref = deploy_ref(os.environ)
    except WrapperError as exc:
        say(str(exc))
        return 2
    shell = shell or Shell(env=clean_environment(os.environ, options.root), cwd=options.root)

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
        interrupted = Interrupted()
        previous = {sig: signal.signal(sig, interrupted) for sig in (signal.SIGTERM, signal.SIGINT)}
        try:
            if options.command == "build":
                update_checkout(shell, options.root / "repo", ref)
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
                interrupted=interrupted,
                ref=ref,
            )
        except WrapperError as exc:
            say(str(exc))
            return 2
        finally:
            for sig, handler in previous.items():
                signal.signal(sig, handler)


if __name__ == "__main__":
    sys.exit(main())
