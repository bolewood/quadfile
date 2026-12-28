"""Exercise the handoff with a disposable local Git remote, without GitHub."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest


class Review(unittest.TestCase):
    def test_one_proposal(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out, repo = root / "review", root / "checkout"
            out.mkdir()
            repo.mkdir()
            script = Path(__file__).with_name("finance_review.sh").resolve()

            def git(*args):
                subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)

            def prepare(status, ok=True):
                (out / "summary.json").write_text(json.dumps({"status": status}))
                result = subprocess.run(["bash", script, out], cwd=repo, capture_output=True)
                self.assertEqual(result.returncode == 0, ok, result.stderr)

            git("init", "-b", "main")
            git("remote", "add", "origin", ".")
            snapshot, other = (repo / f"web/src/data/finance/{slug}.json" for slug in ("bates", "duke"))
            snapshot.parent.mkdir(parents=True)
            snapshot.write_text("old\n")
            other.write_text("old\n")
            git("add", ".")
            git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "baseline")
            patch = out / "refresh.patch"
            prepare("unchanged")
            self.assertFalse(patch.exists())
            snapshot.write_text("new\n")
            (out / "summary.md").write_text("Evidence\n")
            prepare("blocked", False)
            for unrelated in (repo / "unrelated", snapshot.with_name("new-school.json")):
                unrelated.touch()
                prepare("changed", False)
                unrelated.unlink()
            other.unlink()
            prepare("changed", False)
            other.write_text("old\n")
            prepare("changed")
            body = (out / "review.md").read_text()
            self.assertIn("Evidence", body)
            self.assertIn("`chore/ipeds-finance` into `main`", body)
            git("restore", ".")
            git("apply", "--index", patch)
            self.assertEqual(snapshot.read_text(), "new\n")
            git("switch", "-c", "chore/ipeds-finance")
            git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "proposal")
            git("switch", "main")
            patch.unlink()
            snapshot.write_text("new\n")
            prepare("changed")
            self.assertFalse(patch.exists())
            snapshot.write_text("revised\n")
            prepare("changed")
            self.assertTrue(patch.exists())
