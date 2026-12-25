"""CI must not restore Next's data cache: smoke tests would compare old production data (#751)."""

import unittest
from pathlib import Path

import yaml

CI = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "ci.yml"
NAMESPACE = "next-tsbuildinfo-"


class NextCacheTest(unittest.TestCase):
    def setUp(self) -> None:
        steps = yaml.safe_load(CI.read_text(encoding="utf-8"))["jobs"]["web"]["steps"]
        self.caches = [s["with"] for s in steps if ".next" in str(s.get("with", {}).get("path", ""))]

    def test_only_type_check_state_is_cached(self) -> None:
        self.assertEqual([c["path"] for c in self.caches], ["web/.next/cache/.tsbuildinfo"])

    def test_no_key_or_fallback_reaches_the_old_whole_directory_caches(self) -> None:
        for cache in self.caches:
            for key in [cache["key"], *cache.get("restore-keys", "").split("\n")]:
                if key:
                    self.assertTrue(key.startswith(NAMESPACE), key)


if __name__ == "__main__":
    unittest.main()
