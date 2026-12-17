"""Tests for host/quadfile_worker.py, the owned-machine batch wrapper (#574)."""

from __future__ import annotations

import datetime as dt
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
HOST = HERE / "host"

spec = importlib.util.spec_from_file_location("quadfile_worker", HOST / "quadfile_worker.py")
qw = importlib.util.module_from_spec(spec)
assert spec.loader is not None
sys.modules["quadfile_worker"] = qw
spec.loader.exec_module(qw)

NOW = dt.datetime(2026, 12, 1, 8, 17, 0, tzinfo=dt.timezone.utc)


def make_root(tmp: Path) -> Path:
    """A fake /srv/quadfile with the tag inputs and a valid env file."""
    root = tmp / "srv"
    repo = root / "repo"
    for rel in qw.TAG_INPUTS:
        (repo / rel).parent.mkdir(parents=True, exist_ok=True)
        (repo / rel).write_text(f"contents of {rel}\n")
    (root / "out").mkdir(parents=True)
    (root / "etc").mkdir()
    env = root / "etc/worker.env"
    env.write_text("SUPABASE_URL=https://example.invalid\nSUPABASE_SERVICE_ROLE_KEY=not-a-key\n")
    env.chmod(0o600)
    return root


class FakeShell:
    def __init__(self, *, dirty: bool = False, image_present: bool = True, worker_code: int = 0,
                 summary: dict | None = None, tags: str = "", leftovers: str = "") -> None:
        self.dirty = dirty
        self.image_present = image_present
        self.worker_code = worker_code
        self.summary = summary
        self.tags = tags
        self.leftovers = leftovers
        self.calls: list[list[str]] = []
        self.started: list[list[str]] = []
        self.stream_env: dict | None = None
        self.env = {"HOME": "/srv/quadfile", "PATH": qw.SAFE_PATH}

    def environment(self, **extra):
        return {**self.env, **extra}

    def run(self, command, *, capture=False, env=None):
        command = list(command)
        self.calls.append(command)
        if command[:2] == ["docker", "build"]:
            self.build_env = env
        out = ""
        code = 0
        if command[:2] == ["git", "-C"] and command[3] == "status":
            out = " M tools/x.py\n" if self.dirty else ""
        elif command[:2] == ["git", "-C"] and command[3] == "rev-parse":
            out = "0123456789abcdef\n"
        elif command[:3] == ["docker", "image", "inspect"]:
            code = 0 if self.image_present else 1
        elif command[:2] == ["docker", "build"]:
            assert env is not None and env.get("DOCKER_BUILDKIT") == "0"
            self.build_context = Path(command[-1])
            self.context_files = sorted(
                str(p.relative_to(self.build_context)) for p in self.build_context.rglob("*") if p.is_file()
            )
        elif command[:3] == ["docker", "image", "ls"]:
            out = self.tags
        elif command[:2] == ["docker", "ps"]:
            out = self.leftovers
        return subprocess.CompletedProcess(command, code, out, "")

    def stream(self, command, log_path, *, env=None, stop_requested=None, stop_command=None):
        self.calls.append(list(command))
        self.stream_env = env
        self.stop_command = stop_command
        self.stop_requested = stop_requested
        if self.summary is not None:
            run_dir = Path(next(t for t in command if t.endswith(":/out")).rsplit(":", 1)[0])
            (run_dir / "summary.json").write_text(json.dumps(self.summary))
        Path(log_path).write_text("worker output\n")
        return self.worker_code

    def kinds(self) -> list[str]:
        kinds = []
        for c in self.calls:
            if c[:2] == ["git", "-C"]:
                kinds.append(f"git {c[3]}")
            elif c[:2] == ["docker", "run"]:
                if "/repo/tools/ops/record_heartbeat.py" in c:
                    kinds.append(f"heartbeat {c[c.index('--status') + 1]}")
                else:
                    kinds.append("worker")
            else:
                kinds.append(" ".join(c[:3]))
        return kinds


class ImageTagTest(unittest.TestCase):
    def test_tag_is_12_hex_and_changes_with_each_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(Path(tmp))
            repo = root / "repo"
            base = qw.image_tag(repo)
            self.assertRegex(base, r"^[0-9a-f]{12}$")
            self.assertEqual(base, qw.image_tag(repo))
            for rel in qw.TAG_INPUTS:
                original = (repo / rel).read_text()
                (repo / rel).write_text(original + "changed\n")
                self.assertNotEqual(base, qw.image_tag(repo), rel)
                (repo / rel).write_text(original)
            self.assertEqual(base, qw.image_tag(repo))

    def test_moving_bytes_between_inputs_changes_the_tag(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(Path(tmp))
            repo = root / "repo"
            a, b = (repo / qw.TAG_INPUTS[0]), (repo / qw.TAG_INPUTS[1])
            a.write_text("xy")
            b.write_text("z")
            first = qw.image_tag(repo)
            a.write_text("x")
            b.write_text("yz")
            self.assertNotEqual(first, qw.image_tag(repo))

    def test_every_build_input_is_in_the_tag(self):
        self.assertEqual(
            set(qw.TAG_INPUTS),
            {"tools/extraction_worker/host/Dockerfile", "tools/extraction_worker/host/warmup.py",
             "tools/extraction_worker/requirements.lock", ".python-version", qw.SAMPLE_PDF},
        )

    def test_tag_inputs_exist_in_the_repo(self):
        for rel in qw.TAG_INPUTS:
            self.assertTrue((REPO / rel).is_file(), rel)
        self.assertTrue((REPO / qw.SAMPLE_PDF).is_file())


class DockerfileTest(unittest.TestCase):
    def test_base_image_matches_python_version_and_is_pinned(self):
        version = (REPO / ".python-version").read_text().strip()
        dockerfile = (HOST / "Dockerfile").read_text()
        froms = re.findall(r"^FROM\s+(\S+)", dockerfile, re.M)
        self.assertEqual(len(froms), 1)
        self.assertRegex(froms[0], rf"^python:{re.escape(version)}-slim@sha256:[0-9a-f]{{64}}$")

    def test_font_rules(self):
        dockerfile = (HOST / "Dockerfile").read_text()
        self.assertIn("ttf-mscorefonts-installer", dockerfile)
        self.assertIn("fonts-dejavu-core", dockerfile)
        self.assertIn("liberation*", dockerfile)
        for font in ("DejaVuSans.ttf", "times.ttf", "arial.ttf"):
            self.assertIn(font, dockerfile)
        self.assertIn("HF_HUB_OFFLINE=1", dockerfile)

    def test_libreoffice_can_open_word_and_excel_files(self):
        # docx_to_pdf.py renders .docx and .xlsx. Writer alone cannot load a
        # workbook ("source file could not be loaded"), so every xlsx fallback
        # failed on the worker host until Calc was added (NYU 2023-24).
        workflow = (REPO / ".github/workflows/ops-extraction-worker.yml").read_text()
        for name, text in (("Dockerfile", (HOST / "Dockerfile").read_text()), ("workflow", workflow)):
            joined = text.replace("\\\n", " ")  # shell line continuations
            installs = " ".join(re.findall(r"apt-get install[^\n]*", joined))
            for package in ("libreoffice-writer-nogui", "libreoffice-calc-nogui"):
                self.assertIn(package, installs, f"{name} does not install {package}")


class WorkerArgsTest(unittest.TestCase):
    def test_scheduled_defaults(self):
        args = qw.worker_args("schedule", [])
        self.assertEqual(args[:6], ["--env", qw.CONTAINER_ENV, "--trigger", "schedule", "--summary-json", "/out/summary.json"])
        self.assertEqual(args[6:], list(qw.SCHEDULED_ARGS))
        self.assertIn("--reconcile-pending", args)
        self.assertNotIn("--no-bulk-reader-lease", args)

    def test_scheduled_seeds_metadata_only_when_asked(self):
        self.assertNotIn("--seed-projection-metadata", qw.worker_args("schedule", []))
        self.assertEqual(qw.worker_args("schedule", [], seed=True)[-1], "--seed-projection-metadata")
        # An operator batch passes its own arguments only.
        self.assertNotIn("--seed-projection-metadata", qw.worker_args("operator", ["--limit", "5"], seed=True))

    def test_scheduled_takes_no_arguments(self):
        with self.assertRaises(qw.WrapperError):
            qw.worker_args("schedule", ["--limit", "500"])

    def test_operator_needs_arguments(self):
        with self.assertRaises(qw.WrapperError):
            qw.worker_args("operator", [])

    def test_operator_arguments_pass_through(self):
        args = qw.worker_args("operator", ["--requeue-document-ids", "a,b", "--force-reextract", "--reclean"])
        self.assertEqual(args[3], "operator")
        self.assertEqual(args[6:], ["--requeue-document-ids", "a,b", "--force-reextract", "--reclean"])

    def test_wrapper_options_and_abbreviations_are_refused(self):
        for bad in (
            ["--env", "/tmp/other.env"],
            ["--env=/tmp/other.env"],
            ["--trigger", "schedule"],
            ["--trig=schedule"],
            ["--summary-json", "/out/x.json"],
            ["--summ", "x"],
            ["--run-url", "https://example.invalid"],
            ["--no-bulk-reader-lease"],
            ["--no-bulk"],
            ["--limit", "5", "--no-bulk-reader-lease"],
        ):
            with self.assertRaises(qw.WrapperError, msg=bad):
                qw.worker_args("operator", bad)

    def test_values_that_are_not_options_are_fine(self):
        qw.worker_args("operator", ["--school", "env-college", "--limit", "5"])
        qw.worker_args("operator", ["--limit", "5", "--"])


class EnvFileTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "worker.env"

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, text: str, mode: int = 0o600) -> None:
        if self.path.exists():
            self.path.chmod(0o600)
        self.path.write_text(text)
        self.path.chmod(mode)

    def test_valid_file(self):
        self.write("# comment\nSUPABASE_URL=https://example.invalid\nSUPABASE_SERVICE_ROLE_KEY=k\nREVALIDATE_SECRET=s\n")
        qw.check_env_file(self.path)

    def test_returns_only_the_environment_pair(self):
        self.write("SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=k\nREVALIDATE_SECRET=s\nQUADFILE_REVALIDATE_URL=\n")
        self.assertEqual(qw.check_env_file(self.path), {"REVALIDATE_SECRET": "s"})

    def test_malformed_lines_are_refused(self):
        for text in (
            "SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=k\nREVALIDATE_SECRET = s\n",
            "SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=k\n REVALIDATE_SECRET=s\n",
            "SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=k \n",
            "SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=\n",
            "SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=k\nexport X=1\n",
            "SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=k\nREVALIDATE_SECRET=a\x00b\n",
            "SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=k\nREVALIDATE_SECRET=abc\"\n",
            "SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=k\nREVALIDATE_SECRET=abc # note\n",
            'SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY="k" \n',
        ):
            self.write(text)
            with self.assertRaises(qw.WrapperError, msg=repr(text)) as caught:
                qw.check_env_file(self.path)
            self.assertNotIn("=k", str(caught.exception))

    def test_unreadable_file_is_a_refusal_not_a_crash(self):
        self.write("SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=k\n")
        self.path.write_bytes(b"SUPABASE_URL=\xff\n")
        with self.assertRaises(qw.WrapperError):
            qw.check_env_file(self.path)

    def test_group_or_world_readable_is_refused(self):
        for mode in (0o640, 0o604, 0o644, 0o700, 0o400, 0o000):
            self.write("SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=k\n", mode)
            with self.assertRaises(qw.WrapperError, msg=oct(mode)):
                qw.check_env_file(self.path)

    def test_other_owner_is_refused(self):
        self.write("SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=k\n")
        with self.assertRaises(qw.WrapperError):
            qw.check_env_file(self.path, euid=os.geteuid() + 1)

    def test_missing_name_is_named_and_values_never_appear(self):
        self.write("SUPABASE_URL=https://secret-host.invalid\n")
        with self.assertRaises(qw.WrapperError) as caught:
            qw.check_env_file(self.path)
        self.assertIn("SUPABASE_SERVICE_ROLE_KEY", str(caught.exception))
        self.assertNotIn("secret-host", str(caught.exception))

    def test_quoted_value_is_refused_without_printing_it(self):
        self.write("SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY='sk-very-secret'\n")
        with self.assertRaises(qw.WrapperError) as caught:
            qw.check_env_file(self.path)
        self.assertIn("SUPABASE_SERVICE_ROLE_KEY", str(caught.exception))
        self.assertNotIn("sk-very-secret", str(caught.exception))

    def test_missing_file(self):
        with self.assertRaises(qw.WrapperError):
            qw.check_env_file(self.path)


class CommandTest(unittest.TestCase):
    def test_worker_command(self):
        command = qw.worker_command(
            tag="0123456789ab", name="quadfile-worker-x", repo=Path("/srv/quadfile/repo"),
            env_file=Path("/srv/quadfile/etc/worker.env"), run_dir=Path("/srv/quadfile/out/r"),
            host_label="owned", args=["--limit", "5"],
        )
        self.assertEqual(command[:3], ["docker", "run", "--rm"])
        self.assertIn("/srv/quadfile/repo:/repo:ro", command)
        self.assertIn(f"/srv/quadfile/etc/worker.env:{qw.CONTAINER_ENV}:ro", command)
        self.assertIn("/srv/quadfile/out/r:/out", command)
        self.assertNotIn("--env-file", command)
        self.assertIn("QUADFILE_WORKER_HOST_LABEL=owned", command)
        self.assertEqual(command[command.index("--user") + 1], f"{os.getuid()}:{os.getgid()}")
        self.assertEqual(command[command.index("--label") + 1], qw.CONTAINER_LABEL)
        image_at = command.index("local/quadfile-worker:0123456789ab")
        self.assertEqual(command[image_at + 1 :], ["python", "/repo/tools/extraction_worker/worker.py", "--limit", "5"])
        # Docker options all come before the image; none of these belong in a CPU batch.
        for absent in ("--gpus", "--network", "--privileged", "-it"):
            self.assertNotIn(absent, command)

    def test_environment_names_are_passed_without_values(self):
        command = qw.worker_command(
            tag="0123456789ab", name="n", repo=Path("/r"), env_file=Path("/e"), run_dir=Path("/o"),
            host_label="owned", args=[], passed_names=["REVALIDATE_SECRET"],
        )
        at = command.index("REVALIDATE_SECRET")
        self.assertEqual(command[at - 1], "-e")

    def test_heartbeat_commands(self):
        start = qw.heartbeat_command(tag="0123456789ab", repo=Path("/r"), env_file=Path("/e"),
                                     status="running", trigger="schedule")
        self.assertNotIn("--summary-json", start)
        self.assertIn("--user", start)
        self.assertIn("/repo/tools/ops/record_heartbeat.py", start)
        finish = qw.heartbeat_command(tag="0123456789ab", repo=Path("/r"), env_file=Path("/e"),
                                      status="error", trigger="operator", run_dir=Path("/o"),
                                      error_code="job_failed")
        self.assertIn("/o:/out:ro", finish)
        self.assertEqual(finish[finish.index("--summary-json") + 1], "/out/heartbeat.json")
        self.assertEqual(finish[finish.index("--error-code") + 1], "job_failed")
        self.assertEqual(finish[finish.index("--station") + 1], "extraction_worker")

    def test_heartbeat_triggers_are_valid_for_record_heartbeat(self):
        sys.path.insert(0, str(REPO / "tools/ops"))
        import record_heartbeat

        for trigger in ("schedule", "operator"):
            self.assertIn(trigger, record_heartbeat.VALID_TRIGGERS)
        self.assertIn("job_failed", record_heartbeat.VALID_ERROR_CODES)


class HeartbeatSummaryTest(unittest.TestCase):
    def test_fields_and_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "summary.json"
            self.assertEqual(qw.heartbeat_summary(path), qw.EMPTY_HEARTBEAT)
            path.write_text("not json")
            self.assertEqual(qw.heartbeat_summary(path), qw.EMPTY_HEARTBEAT)
            path.write_text(json.dumps({"extracted": 3, "failed": 1, "pending_remaining": 9,
                                        "stopped_reason": "cap", "other": "x"}))
            self.assertEqual(qw.heartbeat_summary(path), {"extracted": 3, "failed": 1,
                                                          "pending_remaining": 9, "stopped_reason": "cap"})

    def test_guard_holds_must_be_a_subset_of_failed_attempts(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "summary.json"
            for invalid in (-1, 3, True, "2", None):
                with self.subTest(invalid=invalid):
                    path.write_text(json.dumps({"failed": 2, "held_count": invalid}))
                    self.assertNotIn("held_count", qw.heartbeat_summary(path))
            for held in (0, 1, 2):
                path.write_text(json.dumps({"failed": 2, "held_count": held}))
                self.assertEqual(qw.heartbeat_summary(path)["held_count"], held)


class PruneTest(unittest.TestCase):
    def test_only_old_run_dirs(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            for name in ("20261030T081700Z-schedule", "20261101T081700Z-operator",
                         "20261110T081700Z-schedule", "notes", "20261001T000000Z-other"):
                (out / name).mkdir()
            (out / "20261001T081700Z-schedule").write_text("a file, not a run")
            old = [p.name for p in qw.old_run_dirs(out, NOW)]
            self.assertEqual(old, ["20261030T081700Z-schedule"])

    def test_stale_tags(self):
        self.assertEqual(
            qw.stale_image_tags(["0123456789ab", "abcdefabcdef", "phase2-a9ab6c7", "latest", "<none>"],
                                keep="0123456789ab"),
            ["abcdefabcdef"],
        )


class SudoTest(unittest.TestCase):
    """Operators run batches as quadfile through sudo; nothing they pass may
    change the checkout, the image, the mounts or the env file."""

    def test_root_is_fixed_under_sudo(self):
        qw.check_invocation(qw.DEFAULT_ROOT.resolve(), "owned", {"SUDO_USER": "op"})
        qw.check_invocation(Path("/tmp/elsewhere"), "owned", {})
        with self.assertRaises(qw.WrapperError):
            qw.check_invocation(Path("/tmp/elsewhere"), "owned", {"SUDO_USER": "op"})

    def test_host_label_is_a_plain_word(self):
        for bad in ("", "Owned", "a b", "--privileged", "x=y", "a" * 33, "-v", "owned\n"):
            with self.assertRaises(qw.WrapperError, msg=bad):
                qw.check_invocation(qw.DEFAULT_ROOT.resolve(), bad, {})
        qw.check_invocation(qw.DEFAULT_ROOT.resolve(), "owned-a", {})


class EnvironmentTest(unittest.TestCase):
    def test_caller_environment_does_not_reach_git_or_docker(self):
        caller = {
            "HOME": "/home/op", "PATH": "/home/op/bin:/usr/bin", "GIT_DIR": "/home/op/evil",
            "GIT_CONFIG_GLOBAL": "/home/op/.gitconfig", "DOCKER_HOST": "tcp://elsewhere:2375",
            "DOCKER_CONFIG": "/home/op/.docker", "QUADFILE_ROOT": "/tmp/x", "LD_PRELOAD": "/tmp/x.so",
            "PYTHONPATH": "/tmp", "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "TZ": "UTC",
        }
        self.assertEqual(
            qw.clean_environment(caller, Path("/srv/quadfile")),
            {"HOME": "/srv/quadfile", "PATH": qw.SAFE_PATH, "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "TZ": "UTC"},
        )

    def test_shell_runs_with_its_environment_and_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            shell = qw.Shell(env={"PATH": qw.SAFE_PATH, "MARK": "clean"}, cwd=Path(tmp))
            with mock.patch.dict(os.environ, {"MARK": "caller"}):
                out = shell.run(["sh", "-c", 'echo "$MARK"; pwd -P'], capture=True).stdout.split()
                self.assertEqual(shell.environment(EXTRA="1")["MARK"], "clean")
        self.assertEqual(out, ["clean", str(Path(tmp).resolve())])

    def test_main_gives_the_shell_a_clean_environment(self):
        made = []

        def make(**kwargs):
            made.append(kwargs)
            return FakeShell()

        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(Path(tmp))
            with mock.patch.object(qw, "Shell", side_effect=make), \
                    mock.patch.dict(os.environ, {"GIT_DIR": "/evil", "HOME": "/home/op"}):
                qw.main(["--root", str(root), "build"])
        self.assertEqual(made[0]["cwd"], root.resolve())
        self.assertEqual(made[0]["env"]["HOME"], str(root.resolve()))
        self.assertNotIn("GIT_DIR", made[0]["env"])


class RunBatchTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = make_root(Path(self.tmp.name))

    def tearDown(self):
        self.tmp.cleanup()

    def main(self, argv, shell):
        return qw.main(["--root", str(self.root), *argv], shell=shell, now=lambda: NOW)

    def test_scheduled_batch_order_and_ok_heartbeat(self):
        shell = FakeShell(summary={"extracted": 2, "failed": 1, "held_count": 1,
                                   "pending_remaining": 0, "stopped_reason": "complete"})
        self.assertEqual(self.main(["scheduled"], shell), 0)
        self.assertEqual(
            shell.kinds(),
            ["git status", "git fetch", "git checkout", "git rev-parse", "docker image inspect",
             "docker ps -q", "heartbeat running", "worker", "heartbeat ok"],
        )
        run_dir = self.root / "out/20261201T081700Z-schedule"
        self.assertEqual(json.loads((run_dir / "heartbeat.json").read_text()), shell.summary)
        self.assertTrue((run_dir / "worker.log").exists())
        worker = shell.calls[7]
        self.assertIn("--reconcile-pending", worker)
        self.assertEqual(worker[worker.index("--trigger") + 1], "schedule")
        self.assertEqual(shell.calls[2][-1], "FETCH_HEAD")

    def test_deploy_ref_defaults_to_main(self):
        shell = FakeShell()
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("QUADFILE_DEPLOY_REF", None)
            self.assertEqual(self.main(["scheduled"], shell), 0)
        self.assertEqual(shell.calls[1][-1], "refs/heads/main")

    def test_deploy_ref_from_the_unit_environment(self):
        shell = FakeShell()
        with mock.patch.dict(os.environ, {"QUADFILE_DEPLOY_REF": "production"}):
            self.assertEqual(self.main(["scheduled"], shell), 0)
        self.assertEqual(shell.calls[1][-1], "refs/heads/production")
        self.assertEqual(shell.calls[2][-1], "FETCH_HEAD")

    def test_deploy_ref_rejects_anything_but_a_branch_name(self):
        for bad in ("-upload-pack=x", "main..x", "a b", "refs/heads/", "x.lock"):
            shell = FakeShell()
            with mock.patch.dict(os.environ, {"QUADFILE_DEPLOY_REF": bad}):
                self.assertEqual(self.main(["scheduled"], shell), 2, bad)
            self.assertEqual(shell.calls, [], bad)

    def test_only_the_0817_batch_seeds_metadata(self):
        seeded = FakeShell()
        self.assertEqual(self.main(["scheduled"], seeded), 0)   # NOW is 08:17 UTC
        self.assertIn("--seed-projection-metadata", seeded.calls[7])
        later = NOW + dt.timedelta(hours=4)
        plain = FakeShell()
        self.assertEqual(qw.main(["--root", str(self.root), "scheduled"], shell=plain, now=lambda: later), 0)
        self.assertNotIn("--seed-projection-metadata", plain.calls[7])
        self.assertIn("--reconcile-pending", plain.calls[7])

    def test_operator_batch_with_hold_and_error_stays_failed(self):
        shell = FakeShell(worker_code=1, summary={"extracted": 3, "failed": 2, "held_count": 1,
                                                  "pending_remaining": 5, "stopped_reason": "cap"})
        self.assertEqual(self.main(["run", "--", "--limit", "5"], shell), 1)
        self.assertEqual(shell.kinds()[-1], "heartbeat error")
        heartbeat = self.root / "out/20261201T081700Z-operator/heartbeat.json"
        self.assertEqual(json.loads(heartbeat.read_text()), shell.summary)

    def test_worker_failure_sends_error_heartbeat_and_exit_code(self):
        shell = FakeShell(worker_code=2)
        self.assertEqual(self.main(["run", "--", "--limit", "5"], shell), 2)
        finish = shell.calls[-1]
        self.assertEqual(finish[finish.index("--status") + 1], "error")
        self.assertEqual(finish[finish.index("--error-code") + 1], "job_failed")
        heartbeat = json.loads((self.root / "out/20261201T081700Z-operator/heartbeat.json").read_text())
        self.assertEqual(heartbeat["stopped_reason"], "error")

    def test_dirty_checkout_refuses_before_fetch_or_docker(self):
        shell = FakeShell(dirty=True)
        self.assertEqual(self.main(["scheduled"], shell), 2)
        self.assertEqual(shell.kinds(), ["git status"])

    def test_bad_env_file_refuses_before_anything_runs(self):
        (self.root / "etc/worker.env").chmod(0o644)
        shell = FakeShell()
        self.assertEqual(self.main(["scheduled"], shell), 2)
        self.assertEqual(shell.calls, [])

    def test_bad_host_label_runs_nothing(self):
        shell = FakeShell()
        self.assertEqual(self.main(["--host-label", "Owned Box", "run", "--", "--limit", "5"], shell), 2)
        self.assertEqual(shell.calls, [])

    def test_other_root_under_sudo_runs_nothing(self):
        shell = FakeShell()
        with mock.patch.dict(os.environ, {"SUDO_USER": "op"}):
            self.assertEqual(self.main(["run", "--", "--limit", "5"], shell), 2)
        self.assertEqual(shell.calls, [])

    def test_run_arguments_cannot_change_docker_options(self):
        plain = FakeShell()
        self.assertEqual(self.main(["run", "--", "--limit", "5"], plain), 0)
        hostile = FakeShell()
        extra = ["--limit", "5", "-v", "/:/host", "--privileged", "--entrypoint", "sh",
                 "--root", "/tmp/x", "--image", "evil:latest", "--mount", "type=bind,src=/,dst=/h",
                 "--env-file", "/tmp/x.env", "-e", "SUPABASE_URL=x", "--network", "host"]
        later = NOW + dt.timedelta(minutes=1)
        self.assertEqual(qw.main(["--root", str(self.root), "run", "--", *extra], shell=hostile, now=lambda: later), 0)
        image = next(t for t in plain.calls[7] if t.startswith(qw.IMAGE_REPO + ":"))
        before = plain.calls[7][: plain.calls[7].index(image) + 1]
        # The run name (container name, run directory) differs by the minute.
        worker = [t.replace("081800Z", "081700Z").replace("081800z", "081700z") for t in hostile.calls[7]]
        # Everything up to the image (mounts, env file, user, limits) is the
        # same; the operator's tokens all follow worker.py, inside the container.
        self.assertEqual(worker[: len(before)], before)
        self.assertEqual(worker[len(before):len(before) + 2], ["python", "/repo/tools/extraction_worker/worker.py"])
        self.assertEqual(worker[-len(extra):], extra)
        self.assertEqual(hostile.kinds(), plain.kinds())
        self.assertIn(f"{self.root.resolve() / 'repo'}:/repo:ro", before)
        self.assertIn(f"{self.root.resolve() / 'etc/worker.env'}:{qw.CONTAINER_ENV}:ro", before)

    def test_refused_operator_arguments_run_nothing(self):
        shell = FakeShell()
        self.assertEqual(self.main(["run", "--", "--no-bulk-reader-lease", "--limit", "5"], shell), 2)
        self.assertEqual(shell.calls, [])

    def test_missing_image_is_built_and_old_hash_tags_removed(self):
        shell = FakeShell(image_present=False, tags="abcdefabcdef\nphase2-a9ab6c7\n")
        real_repo_root = REPO
        # Build context needs the real files the image copies.
        repo = self.root / "repo"
        for rel in ("tools/extraction_worker/host/warmup.py", qw.SAMPLE_PDF, "schemas/cds_schema_2025_26.json"):
            (repo / rel).parent.mkdir(parents=True, exist_ok=True)
            (repo / rel).write_bytes((real_repo_root / rel).read_bytes())
        (repo / "tools/extraction_worker/worker.py").write_text("# worker\n")
        (repo / "tools/extraction_worker/test_worker.py").write_text("# test\n")
        (repo / "tools/extraction_worker/.env").write_text("SECRET=x\n")
        (repo / "tools/extraction_worker/__pycache__").mkdir()
        (repo / "tools/extraction_worker/__pycache__/x.pyc").write_text("")
        self.assertEqual(self.main(["run", "--", "--limit", "5"], shell), 0)
        kinds = shell.kinds()
        self.assertLess(kinds.index("docker build --pull=false"), kinds.index("worker"))
        tag = qw.image_tag(repo)
        self.assertIn(["docker", "build", "--pull=false", "-t", f"local/quadfile-worker:{tag}", str(shell.build_context)], shell.calls)
        self.assertIn(["docker", "image", "rm", "local/quadfile-worker:abcdefabcdef"], shell.calls)
        self.assertNotIn(["docker", "image", "rm", "local/quadfile-worker:phase2-a9ab6c7"], shell.calls)
        # The build gets the wrapper's clean environment, never the caller's.
        self.assertEqual(shell.build_env, {**shell.env, "DOCKER_BUILDKIT": "0"})
        self.assertFalse(any(c[:3] == ["docker", "image", "prune"] for c in shell.calls))
        self.assertEqual(
            shell.context_files,
            ["Dockerfile", "repo/schemas/cds_schema_2025_26.json", "repo/tools/extraction_worker/worker.py",
             "requirements.lock", "sample.pdf", "warmup.py"],
        )

    def test_second_batch_waits_for_the_lock(self):
        import fcntl

        with open(self.root / "out/.lock", "w") as held:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            shell = FakeShell()
            self.assertEqual(self.main(["scheduled"], shell), 0)
            self.assertEqual(self.main(["run", "--", "--limit", "5"], shell), 1)
            self.assertEqual(shell.calls, [])

    def test_revalidation_values_reach_docker_only_through_its_environment(self):
        env = self.root / "etc/worker.env"
        env.write_text("SUPABASE_URL=u\nSUPABASE_SERVICE_ROLE_KEY=sk-secret\nREVALIDATE_SECRET=rv-secret\n")
        shell = FakeShell()
        self.assertEqual(self.main(["scheduled"], shell), 0)
        self.assertEqual(shell.stream_env["REVALIDATE_SECRET"], "rv-secret")
        self.assertNotIn("SUPABASE_SERVICE_ROLE_KEY", shell.stream_env)
        # Only the wrapper's clean environment plus the revalidation value.
        self.assertEqual(shell.stream_env, {**shell.env, "REVALIDATE_SECRET": "rv-secret"})
        flat = " ".join(" ".join(c) for c in shell.calls)
        self.assertNotIn("rv-secret", flat)
        self.assertNotIn("sk-secret", flat)

    def test_leftover_containers_are_stopped_before_the_batch(self):
        shell = FakeShell(leftovers="abc123\n")
        self.assertEqual(self.main(["scheduled"], shell), 0)
        stop = ["docker", "stop", "--time", str(qw.STOP_SECONDS), "abc123"]
        self.assertIn(stop, shell.calls)
        self.assertLess(shell.calls.index(stop), shell.kinds().index("worker"))
        self.assertIn(f"label={qw.CONTAINER_LABEL}", shell.calls[shell.kinds().index("docker ps -q")])

    def test_stop_wiring_for_the_worker(self):
        shell = FakeShell()
        self.assertEqual(self.main(["scheduled"], shell), 0)
        worker = shell.calls[shell.kinds().index("worker")]
        name = worker[worker.index("--name") + 1]
        self.assertEqual(shell.stop_command, ["docker", "stop", "--time", str(qw.STOP_SECONDS), name])
        self.assertFalse(shell.stop_requested())

    def test_signal_before_the_worker_starts_runs_no_worker(self):
        class Signalling(FakeShell):
            def run(self, command, *, capture=False, env=None):
                if command[:2] == ["git", "-C"] and command[3] == "fetch":
                    os.kill(os.getpid(), 15)
                return super().run(command, capture=capture, env=env)

        shell = Signalling()
        self.assertEqual(self.main(["scheduled"], shell), 128 + 15)
        self.assertNotIn("worker", shell.kinds())
        self.assertNotIn("heartbeat running", shell.kinds())

    def test_fetch_failure_refuses(self):
        class FailingFetch(FakeShell):
            def run(self, command, *, capture=False, env=None):
                result = super().run(command, capture=capture, env=env)
                if command[:2] == ["git", "-C"] and command[3] == "fetch":
                    result.returncode = 1
                return result

        shell = FailingFetch()
        self.assertEqual(self.main(["scheduled"], shell), 2)
        self.assertNotIn("worker", shell.kinds())

    def test_build_command_builds_and_runs_nothing_else(self):
        shell = FakeShell(image_present=True)
        self.assertEqual(self.main(["build"], shell), 0)
        self.assertEqual(shell.kinds(), ["git status", "git fetch", "git checkout", "git rev-parse",
                                         "docker image inspect"])

    def test_old_runs_are_pruned(self):
        old = self.root / "out/20261020T081700Z-schedule"
        old.mkdir()
        (old / "summary.json").write_text("{}")
        keep = self.root / "out/20261120T081700Z-schedule"
        keep.mkdir()
        self.assertEqual(self.main(["scheduled"], FakeShell()), 0)
        self.assertFalse(old.exists())
        self.assertTrue(keep.exists())


class ShellTest(unittest.TestCase):
    def test_stream_survives_bytes_that_are_not_utf8(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "worker.log"
            code = qw.Shell().stream(
                [sys.executable, "-c", "import sys; sys.stdout.buffer.write(b'ok \\xff\\xfe end\\n'); sys.exit(3)"],
                log,
            )
            self.assertEqual(code, 3)
            self.assertIn("ok", log.read_text())
            self.assertIn("end", log.read_text())

    def test_handler_only_records(self):
        handler = qw.Interrupted()
        self.assertFalse(handler)
        handler(15, None)
        self.assertTrue(handler)
        self.assertEqual(handler.signal, 15)

    def test_stop_request_runs_the_stop_command_from_the_loop(self):
        class Recording(qw.Shell):
            def __init__(self):
                super().__init__()
                self.ran = []

            def run(self, command, *, capture=False, env=None):
                self.ran.append(list(command))
                self.process.terminate()
                return subprocess.CompletedProcess(command, 0, "", "")

        shell = Recording()
        with tempfile.TemporaryDirectory() as tmp:
            code = shell.stream(
                [sys.executable, "-c", "import time; print('started', flush=True); time.sleep(60)"],
                Path(tmp) / "worker.log",
                stop_requested=lambda: True,
                stop_command=["docker", "stop", "x"],
            )
        self.assertEqual(shell.ran, [["docker", "stop", "x"]])
        self.assertNotEqual(code, 0)


class UnitFilesTest(unittest.TestCase):
    def test_service_runs_the_wrapper_as_quadfile(self):
        service = (HOST / "quadfile-worker.service").read_text()
        self.assertIn("User=quadfile", service)
        self.assertIn("Type=oneshot", service)
        exec_start = re.search(r"^ExecStart=(.*)$", service, re.M).group(1).split()
        self.assertEqual(exec_start[1], "/srv/quadfile/repo/tools/extraction_worker/host/quadfile_worker.py")
        self.assertEqual(exec_start[2:], ["scheduled"])
        self.assertNotIn("Restart=", service)
        self.assertIn("KillMode=mixed", service)

    def test_timer_every_4_hours_fits_the_batch_and_the_lamp(self):
        timer = (HOST / "quadfile-worker.timer").read_text()
        when = re.search(r"^OnCalendar=\*-\*-\* 00/(\d+):(\d\d):00 UTC$", timer, re.M)
        self.assertIsNotNone(when)
        every_hours = int(when.group(1))
        self.assertEqual(every_hours, 4)
        self.assertIn("Persistent=true", timer)
        # A batch stops itself before the next one starts.
        deadline = int(qw.SCHEDULED_ARGS[qw.SCHEDULED_ARGS.index("--deadline-minutes") + 1])
        self.assertLess(deadline, every_hours * 60)
        # The lamp goes down only after two runs in a row are missing.
        lamps = (REPO / "web/src/lib/pipeline-lamps.ts").read_text()
        check = re.search(r"function extractionLamp[^{]*\{\s*if \(!scheduledOkWithin\(input, (\w+)\)\)", lamps)
        self.assertIsNotNone(check)
        hours = re.search(rf"const {check.group(1)} = (\d+) \* 60 \* 60 \* 1000;", lamps)
        self.assertIsNotNone(hours)
        # One missed run plus a long batch (deadline, the last document, an
        # image build) stays up; under three intervals, so missed runs show.
        self.assertGreaterEqual(int(hours.group(1)) * 60, 2 * every_hours * 60 + deadline + 30)
        self.assertLess(int(hours.group(1)), 3 * every_hours)
        # The Discord notifier keeps its own copy of the window.
        notifier = (REPO / "tools/ops/notify_discord.py").read_text()
        sla = re.search(r'"extraction_worker": \("(\d+)h", (\d+) \* 3600\)', notifier)
        self.assertIsNotNone(sla)
        self.assertEqual((int(sla.group(1)), int(sla.group(2))), (int(hours.group(1)), int(hours.group(1))))

    def test_runner_workflow_keeps_the_lease(self):
        workflow = (REPO / ".github/workflows/ops-extraction-worker.yml").read_text()
        self.assertIn("python tools/extraction_worker/worker.py", workflow)
        self.assertNotIn("--no-bulk-reader-lease", workflow)


if __name__ == "__main__":
    unittest.main()
