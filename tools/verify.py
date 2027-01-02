#!/usr/bin/env python3
"""Quick offline check of a checkout: python3 tools/verify.py

Checks that the agent and foundation docs are intact, then runs the repo's
existing offline guards. It needs PyYAML, and uses no network, credentials or
database. It does not replace the test suites in .github/workflows/ci.yml.

Exit 0: every check passed. 1: a check failed. 2: a check could not run.
"""

from __future__ import annotations

import importlib.util
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
IMPORTS = ("CLAUDE.md", "web/CLAUDE.md")
DOCS = ("AGENTS.md", "web/AGENTS.md", "docs/PRODUCT.md", "docs/SECURITY.md")
# AGENTS.md must keep pointing at these.
REQUIRED_LINKS = (
    "docs/PRODUCT.md",
    "docs/SECURITY.md",
    "web/AGENTS.md",
    "web/DESIGN_SYSTEM.md",
)
GUARDS = (
    "tools/finder/identity_guard.py",
    "tools/finder/school_redirect_guard.py",
    "tools/ops/check_runtime_api_host.py",
    "tools/ops/lint_gha_heredocs.py",
)
FENCE = re.compile(r"^(```|~~~).*?^\1", re.M | re.S)
LINK = re.compile(r"\]\(([^)\s]+)\)")


def anchors(text: str) -> set[str]:
    """GitHub's heading anchors, without the -1 suffixes for duplicates."""
    found = set()
    for heading in re.findall(r"^#{1,6} +(.+?) *$", FENCE.sub("", text), re.M):
        heading = LINK.sub("]", heading).lower()
        found.add(re.sub(r"[^\w\- ]", "", heading).replace(" ", "-"))
    return found


def check_docs(root: Path) -> list[str]:
    errors = []
    for name in IMPORTS:
        path = root / name
        if not path.is_file() or path.read_text(encoding="utf-8").strip() != "@AGENTS.md":
            errors.append(f"{name}: must contain only @AGENTS.md")
    for name in DOCS:
        path = root / name
        if not path.is_file():
            errors.append(f"{name}: missing")
            continue
        text = path.read_text(encoding="utf-8")
        for link in LINK.findall(FENCE.sub("", text)):
            if re.match(r"[a-z]+:", link):
                continue  # external links need the network
            target, _, anchor = unquote(link).partition("#")
            file = path.parent / target if target else path
            if not file.exists():
                errors.append(f"{name}: broken link {link}")
            elif anchor and file.suffix == ".md":
                if anchor not in anchors(file.read_text(encoding="utf-8")):
                    errors.append(f"{name}: no heading for {link}")
    agents = root / "AGENTS.md"
    if agents.is_file():
        text = agents.read_text(encoding="utf-8")
        errors += [f"AGENTS.md: must mention {p}" for p in REQUIRED_LINKS if p not in text]
    return errors


def main() -> int:
    failed = blocked = False

    errors = check_docs(ROOT)
    print(f"{'FAIL' if errors else 'ok  '} foundation docs")
    for error in errors:
        print(f"     {error}")
    failed = bool(errors)

    has_yaml = importlib.util.find_spec("yaml") is not None
    for guard in GUARDS:
        if not has_yaml and guard.startswith("tools/finder/"):
            print(f"SKIP {guard}: needs PyYAML (python3 -m pip install PyYAML==6.0.3)")
            blocked = True
            continue
        run = subprocess.run(
            [sys.executable, guard], cwd=ROOT, capture_output=True, text=True
        )
        print(f"{'FAIL' if run.returncode else 'ok  '} {guard}")
        if run.returncode:
            print((run.stdout + run.stderr).rstrip())
            failed = True

    if failed:
        print("verify: FAILED")
        return 1
    if blocked:
        print("verify: INCOMPLETE, some checks could not run")
        return 2
    print("verify: passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
