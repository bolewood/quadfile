"""Guardrail preventing silent cross-directory import drift in tools/tier2_extractor/.

Verifies via AST inspection that:
1. Test-reachable modules under tools/tier2_extractor/ only import cross-directory
   files on the allowlist mirrored in .github/workflows/ci.yml (`tier2_re`), and
   no test imports standalone CLI scripts such as fetch_cohort_sources.py.
2. Allowlisted shared modules (b1_derive_totals.py, overlay_serving.py, and
   tools/browser_backend/__init__.py) have zero local imports under tools/.
3. The `tier2_re` regex in .github/workflows/ci.yml matches every dependency and
   excludes unrelated modules in extraction_worker / browser_backend / schema_builder.
"""

from __future__ import annotations

import ast
import re
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
TOOLS_DIR = REPO_ROOT / "tools"
TIER2_DIR = TOOLS_DIR / "tier2_extractor"
CI_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "ci.yml"

TEST_CROSS_DIR_ALLOWLIST = {
    "tools/extraction_worker/b1_derive_totals.py",
    "tools/browser_backend/overlay_serving.py",
    "tools/browser_backend/__init__.py",
}

NON_TEST_CLI_SCRIPTS: dict[str, set[str]] = {
    "tools/tier2_extractor/fetch_cohort_sources.py": {
        "tools/extraction_worker/worker.py",
    },
}

STDLIB_MODULES: frozenset[str] = getattr(
    sys,
    "stdlib_module_names",
    frozenset(sys.builtin_module_names)
    | frozenset(
        {
            "argparse",
            "ast",
            "base64",
            "collections",
            "concurrent",
            "contextlib",
            "copy",
            "csv",
            "ctypes",
            "dataclasses",
            "datetime",
            "decimal",
            "enum",
            "fractions",
            "functools",
            "glob",
            "gzip",
            "hashlib",
            "heapq",
            "inspect",
            "io",
            "itertools",
            "json",
            "logging",
            "math",
            "multiprocessing",
            "operator",
            "os",
            "pathlib",
            "pprint",
            "queue",
            "random",
            "re",
            "shutil",
            "stat",
            "statistics",
            "string",
            "struct",
            "subprocess",
            "sys",
            "tempfile",
            "textwrap",
            "threading",
            "time",
            "traceback",
            "types",
            "typing",
            "unicodedata",
            "unittest",
            "urllib",
            "uuid",
            "warnings",
            "xml",
            "zipfile",
        }
    ),
)

THIRD_PARTY_TOP_LEVEL = frozenset(
    {
        "bs4",
        "cv2",
        "jsonschema",
        "lxml",
        "numpy",
        "openpyxl",
        "PIL",
        "pypdf",
        "pypdfium2",
        "pytesseract",
        "pytest",
        "supabase",
        "yaml",
    }
)


def _repo_rel(path: Path) -> str:
    return path.resolve().relative_to(REPO_ROOT.resolve()).as_posix()


def _resolve_module_path(dotted: str, search_dirs: list[Path]) -> Path | None:
    parts = [p for p in dotted.split(".") if p]
    if not parts:
        return None
    for base in search_dirs:
        candidate = base.joinpath(*parts)
        py_file = candidate.with_suffix(".py")
        if py_file.is_file():
            return py_file
        init_file = candidate / "__init__.py"
        if init_file.is_file():
            return init_file
    return None


def _collect_local_imports(path: Path) -> tuple[set[str], list[str]]:
    """Return (resolved_tools_relpaths, dynamic_import_violations) for a Python file."""
    text = path.read_text(encoding="utf-8")
    tree = ast.parse(text, filename=str(path))
    resolved: set[str] = set()
    dynamic_violations: list[str] = []

    subpkg_dirs = [
        d for d in TOOLS_DIR.iterdir() if d.is_dir() and not d.name.startswith(".")
    ]
    search_dirs = [path.parent, TOOLS_DIR, *sorted(subpkg_dirs)]

    dynamic_names = {
        "__import__",
        "import_module",
        "spec_from_file_location",
        "exec_module",
        "run_path",
        "run_module",
    }
    dynamic_modules = {"importlib", "runpy"}

    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            fn = node.func
            if isinstance(fn, ast.Name) and fn.id in dynamic_names:
                dynamic_violations.append(f"{_repo_rel(path)}:{node.lineno}: {fn.id}()")
            elif isinstance(fn, ast.Attribute) and fn.attr in dynamic_names:
                dynamic_violations.append(f"{_repo_rel(path)}:{node.lineno}: {fn.attr}()")

        elif isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split(".", 1)[0]
                if top in dynamic_modules:
                    dynamic_violations.append(f"{_repo_rel(path)}:{node.lineno}: import {alias.name}")
                    continue
                if top in STDLIB_MODULES or top == "__future__" or top in THIRD_PARTY_TOP_LEVEL:
                    continue
                target = _resolve_module_path(
                    alias.name, [REPO_ROOT, *search_dirs]
                )
                if target is not None and target.resolve().is_relative_to(TOOLS_DIR.resolve()):
                    resolved.add(_repo_rel(target))

        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if node.level > 0:
                anchor = path.parent
                for _ in range(node.level - 1):
                    anchor = anchor.parent
                bases = [anchor]
                if mod:
                    target = _resolve_module_path(mod, bases)
                    if target is not None and target.resolve().is_relative_to(TOOLS_DIR.resolve()):
                        resolved.add(_repo_rel(target))
                    pkg_dir = anchor.joinpath(*mod.split("."))
                    if pkg_dir.is_dir():
                        for alias in node.names:
                            if alias.name == "*":
                                continue
                            sub = _resolve_module_path(alias.name, [pkg_dir])
                            if sub is not None and sub.resolve().is_relative_to(TOOLS_DIR.resolve()):
                                resolved.add(_repo_rel(sub))
                else:
                    for alias in node.names:
                        if alias.name == "*":
                            continue
                        target = _resolve_module_path(alias.name, bases)
                        if target is not None and target.resolve().is_relative_to(TOOLS_DIR.resolve()):
                            resolved.add(_repo_rel(target))
                continue

            top = mod.split(".", 1)[0] if mod else ""
            if top in dynamic_modules:
                dynamic_violations.append(f"{_repo_rel(path)}:{node.lineno}: from {mod} import ...")
                continue
            if top in STDLIB_MODULES or top == "__future__" or top in THIRD_PARTY_TOP_LEVEL:
                continue

            if mod:
                target = _resolve_module_path(mod, [REPO_ROOT, *search_dirs])
                if target is not None and target.resolve().is_relative_to(TOOLS_DIR.resolve()):
                    resolved.add(_repo_rel(target))
                # Also resolve `from browser_backend import overlay_serving` (package -> module).
                mod_parts = mod.split(".")
                for base in (REPO_ROOT, *search_dirs):
                    pkg_dir = base.joinpath(*mod_parts)
                    if pkg_dir.is_dir():
                        for alias in node.names:
                            if alias.name == "*":
                                continue
                            sub = _resolve_module_path(alias.name, [pkg_dir])
                            if sub is not None and sub.resolve().is_relative_to(TOOLS_DIR.resolve()):
                                resolved.add(_repo_rel(sub))

    return resolved, dynamic_violations


def _is_cross_dir_tier2(rel_path: str) -> bool:
    return rel_path.startswith("tools/") and not rel_path.startswith("tools/tier2_extractor/")


def _extract_ci_tier2_regex() -> re.Pattern[str]:
    text = CI_WORKFLOW.read_text(encoding="utf-8")
    match = re.search(r"""tier2_re=['"]([^'"]+)['"]""", text)
    if not match:
        raise AssertionError("Could not find tier2_re='...' in .github/workflows/ci.yml")
    return re.compile(match.group(1))


class Tier2CIDependencyTests(unittest.TestCase):
    def test_tier2_cross_dir_imports_match_allowlist(self) -> None:
        all_py = sorted(TIER2_DIR.rglob("*.py"))
        self.assertTrue(all_py, "No Python files found in tools/tier2_extractor")

        cli_stems = {Path(p).stem for p in NON_TEST_CLI_SCRIPTS}
        for cli_rel in NON_TEST_CLI_SCRIPTS:
            self.assertTrue((REPO_ROOT / cli_rel).is_file(), f"Missing declared CLI script {cli_rel}")

        test_reachable_cross: set[str] = set()
        dynamic_errors: list[str] = []

        for py_path in all_py:
            rel = _repo_rel(py_path)
            imports, dyn = _collect_local_imports(py_path)
            dynamic_errors.extend(dyn)
            cross = {imp for imp in imports if _is_cross_dir_tier2(imp)}

            if rel in NON_TEST_CLI_SCRIPTS:
                self.assertEqual(
                    cross,
                    NON_TEST_CLI_SCRIPTS[rel],
                    f"{rel} cross-directory imports drifted from NON_TEST_CLI_SCRIPTS",
                )
            else:
                # Non-CLI modules (including tests) must not import standalone CLI scripts.
                cli_imports = {
                    imp for imp in imports if Path(imp).stem in cli_stems and imp.startswith("tools/tier2_extractor/")
                }
                self.assertEqual(
                    cli_imports,
                    set(),
                    f"{rel} imports non-test CLI script(s): {sorted(cli_imports)}",
                )
                test_reachable_cross.update(cross)

        self.assertEqual(dynamic_errors, [], f"Dynamic imports banned in tier2_extractor: {dynamic_errors}")
        self.assertEqual(
            test_reachable_cross,
            TEST_CROSS_DIR_ALLOWLIST,
            "Test-reachable cross-directory imports under tools/tier2_extractor/ drifted from "
            "TEST_CROSS_DIR_ALLOWLIST; update ci.yml tier2_re and this allowlist together.",
        )

    def test_allowlisted_shared_modules_have_no_transitive_local_imports(self) -> None:
        for rel in sorted(TEST_CROSS_DIR_ALLOWLIST):
            path = REPO_ROOT / rel
            self.assertTrue(path.is_file(), f"Missing shared module {rel}")
            imports, dyn = _collect_local_imports(path)
            self.assertEqual(dyn, [], f"Dynamic imports banned in {rel}: {dyn}")
            self.assertEqual(
                imports,
                set(),
                f"{rel} introduced transitive local imports {sorted(imports)}; update ci.yml tier2_re.",
            )

    def test_ci_workflow_tier2_filter_covers_all_dependencies(self) -> None:
        pattern = _extract_ci_tier2_regex()

        must_match = sorted(
            TEST_CROSS_DIR_ALLOWLIST
            | {
                "tools/tier2_extractor/template_overlay.py",
                "tools/tier2_extractor/test_template_overlay.py",
                "schemas/cds_schema_2025_26.json",
                "schemas/templates/SOURCES.md",
                "schemas/templates/cds_2025-26_template.pdf",
                "schemas/field_maps/cds_pdf_field_map_2025_26.json",
                "tools/ci-requirements.txt",
                ".github/workflows/ci.yml",
            }
        )
        for path in must_match:
            self.assertRegex(path, pattern, f"tier2_re in ci.yml failed to match {path}")

        must_not_match = [
            "tools/extraction_worker/worker.py",
            "tools/extraction_worker/tier4_cleaner.py",
            "tools/browser_backend/project_browser_data.py",
            "tools/schema_builder/decode_checkboxes.py",
            "web/src/app/page.tsx",
            "data/early-rounds/schools.json",
        ]
        for path in must_not_match:
            self.assertNotRegex(path, pattern, f"tier2_re in ci.yml unexpectedly matched {path}")


if __name__ == "__main__":
    unittest.main()
