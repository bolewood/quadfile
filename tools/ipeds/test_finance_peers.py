from __future__ import annotations

import unittest

from tools.ipeds import finance_f2 as f2
from tools.ipeds import finance_peers as peers
from tools.ipeds.test_finance_f2 import FLAGS, PLACE, row

FOCAL = "100000"


def release(count: int = 20, changes: dict | None = None) -> f2.Release:
    """A focal college plus `count` peers. Peer n returns n/1000 of $1,000.

    `changes` maps a filer's index (0 is the focal college) to any of amounts,
    item_flags, flags and place overrides.
    """
    finance, flags, directory = {}, {}, {}
    for n in range(count + 1):
        override = (changes or {}).get(n, {})
        unitid = str(int(FOCAL) + n)
        # A distinct close keeps filers from looking like one shared total.
        amounts = {"F2H02": 975 + n + n, "F2H03A": 20, "F2H03B": n, "F2H03C": -45, "F2H03D": n}
        amounts |= override.get("amounts", {})
        for records, values in (
            (finance, row(amounts, override.get("item_flags")) | {"UNITID": unitid}),
            (flags, FLAGS | override.get("flags", {})),
            (directory, PLACE | override.get("place", {})),
        ):
            records[unitid] = f2.Record(n + 2, values)
    tables = (
        f2.Table(f"{name}.zip", "0" * 64, f"{name}.csv", "0" * 64, frozenset(records[FOCAL].values), records)
        for name, records in (("F", finance), ("FLAGS", flags), ("HD", directory))
    )
    return f2.Release(2023, *tables, "D.zip", "0" * 64, "Provisional release")


def run(data: f2.Release, previous_band=None, withdrawn=None, unitid=FOCAL):
    year = f2.build_year(data, unitid, withdrawn=(withdrawn or {}).get(unitid))
    return peers.build_peers(data, withdrawn or {})(year, previous_band)


class Counts(unittest.TestCase):
    def assert_reconciles(self, peer, data):
        self.assertEqual(peer["count"] + sum(peer["excluded"].values()), len(data.finance.records))
        self.assertEqual(peer["count"], sum(peer["ends"].values()))

    def test_nineteen_is_withheld_and_twenty_is_shown(self):
        for count, shown in ((19, False), (20, True)):
            data = release(count)
            result = run(data)
            for group in ("byBand", "broader"):
                for metric in peers.METRICS:
                    with self.subTest(count=count, group=group, metric=metric):
                        peer = result[group][metric]
                        self.assertEqual(peer["count"], count)
                        self.assertEqual(peer["excluded"], {"This college": 1})
                        self.assertEqual(peer["median"] is not None, shown)
                        self.assertEqual("reason" in peer, not shown)
                        self.assert_reconciles(peer, data)
        returns = result["byBand"]["investmentReturn"]
        for name, expected in (("q1", 0.00575), ("median", 0.0105), ("q3", 0.01525)):
            self.assertAlmostEqual(returns[name], expected)

    def test_zero_counts_and_missing_does_not(self):
        data = release(22, {
            1: {"amounts": {"F2H03C": 0, "F2H02": 1021, "F2H03D": 0}},
            2: {"amounts": {"F2H03C": ""}},
            3: {"item_flags": {"F2H03C": "P"}},
        })
        peer = run(data)["byBand"]["distribution"]
        self.assertEqual((peer["count"], peer["zeros"]), (20, 1))
        self.assertEqual(peer["excluded"][peers.HELD["distribution"]], 2)
        self.assert_reconciles(peer, data)


class Membership(unittest.TestCase):
    def test_band_cuts_and_change(self):
        self.assertEqual(
            [peers.opening_band(v) for v in (None, 0, 49_999_999, 50_000_000, 250_000_000, 1_000_000_000)],
            [None, None, *peers.BANDS],
        )
        data = release(21, {1: {"amounts": {"F2H01": 50_000_000, "F2H02": 49_999_977}}})
        first = run(data)
        self.assertEqual((first["band"], first["bandChanged"]), (peers.BANDS[0], False))
        self.assertEqual(first["byBand"]["distribution"]["count"], 20)
        self.assertEqual(first["byBand"]["distribution"]["excluded"]["Different opening endowment band"], 1)
        self.assertEqual(first["broader"]["distribution"]["count"], 21)
        self.assertFalse(run(data, peers.BANDS[0])["bandChanged"])
        self.assertTrue(run(data, peers.BANDS[1])["bandChanged"])

    def test_returns_match_month_and_year_while_distributions_pool(self):
        data = release(23, {
            1: {"flags": {"FYBEG": "062022", "FYEND": "052023"}},
            2: {"flags": {"FYBEG": "012022", "FYEND": "122022"}},
            3: {"flags": {"FYBEG": "092022"}},
        })
        result = run(data)["broader"]
        self.assertEqual(result["investmentReturn"]["ends"], {"2023-06": 20})
        self.assertEqual(result["investmentReturn"]["excluded"]["Different fiscal period end"], 2)
        self.assertEqual(result["distribution"]["ends"], {"2022-12": 1, "2023-05": 1, "2023-06": 20})
        self.assertEqual(result["distribution"]["excluded"]["Period is not twelve months"], 1)

    def test_independent_entity_rules(self):
        same = {"amounts": {"F2H02": 5000, "F2H03D": 4030}}
        for change, reason in (
            ({"place": {"STABBR": "PR"}}, "Outside the 50 states and DC"),
            ({"place": {"ICLEVEL": "2"}}, "Not a four-year institution"),
            ({"place": {"DEGGRANT": "2"}}, "Not degree-granting"),
            ({"place": {"UGOFFER": "2"}}, "No undergraduate offering"),
            ({"place": {"CONTROL": "1"}}, "Not private nonprofit"),
            ({"place": {"F1SYSTYP": "1"}}, "Campus scope unresolved in a multi-campus system"),
            ({"flags": {"PRCH_F": "1"}}, "Not a standalone finance reporter"),
        ):
            with self.subTest(reason=reason):
                excluded = run(release(3, {1: change}))["broader"]["distribution"]["excluded"]
                self.assertEqual(excluded[reason], 1)
                self.assertIsNone(run(release(3, {0: change})))
        excluded = run(release(3, {1: same, 2: same}))["broader"]["distribution"]["excluded"]
        self.assertEqual(excluded["Endowment total shared with another filer"], 2)


class Holds(unittest.TestCase):
    def test_withdrawal_removes_only_the_dependent_ratio(self):
        withdrawn = {"100001": {"F2H03C": "Under review"}}
        result = run(release(), withdrawn=withdrawn)["broader"]
        self.assertEqual((result["distribution"]["count"], result["investmentReturn"]["count"]), (19, 20))
        self.assertIsNone(result["distribution"]["median"])
        self.assertIsNotNone(result["investmentReturn"]["median"])

    def test_withdrawn_opening_holds_both_and_the_focal_comparison(self):
        data = release(21)
        result = run(data, withdrawn={"100001": {"F2H01": "Under review"}})["broader"]
        self.assertEqual({p["count"] for p in result.values()}, {20})
        self.assertIsNone(run(data, withdrawn={FOCAL: {"F2H01": "Under review"}}))

    def test_held_focal_ratio_keeps_peer_figures(self):
        result = run(release(), withdrawn={FOCAL: {"F2H03C": "Under review"}})
        self.assertEqual(result["byBand"]["distribution"]["count"], 20)

    def test_source_disagreement_survives_a_withdrawal_or_generated_residual(self):
        for change, withdrawn in (
            ({"amounts": {"F2H03D": 99}}, None),
            ({"amounts": {"F2H03D": 99}}, {"100001": {"F2H02": "Under review"}}),
            ({"amounts": {"F2H03D": 99}, "item_flags": {"F2H03D": "G"}}, None),
        ):
            with self.subTest(change=change, withdrawn=withdrawn):
                result = run(release(changes={1: change}), withdrawn=withdrawn)["broader"]
                for peer in result.values():
                    self.assertEqual((peer["count"], peer["excluded"][peers.DISAGREEMENT]), (19, 1))

    def test_positive_distribution_is_counted_apart(self):
        result = run(release(21, {1: {"amounts": {"F2H03C": 45, "F2H03D": -89}}}))["broader"]
        self.assertEqual(result["distribution"]["excluded"], {"This college": 1, peers.POSITIVE: 1})
        self.assertEqual(result["investmentReturn"]["count"], 21)

    def test_year_without_components_has_no_comparison(self):
        data = release()
        for record in data.finance.records.values():
            for code in f2.UNSUPPORTED[2019]:
                del record.values[code], record.values[f"X{code}"]
        for record in data.flags.records.values():
            record.values.update(FYBEG="072018", FYEND="062019")
        self.assertIsNone(run(data._replace(fy=2019)))

    def test_wrong_inputs_fail(self):
        data = release(1)
        with self.assertRaises(f2.SourceError):
            peers.build_peers(data, {"999999": {"F2H01": "Under review"}})
        for_year = peers.build_peers(data, {})
        year = f2.build_year(data, FOCAL)
        with self.assertRaises(f2.SourceError):
            for_year(year, unitid="100001")
        with self.assertRaises(f2.SourceError):
            for_year(year | {"fy": 2022})


if __name__ == "__main__":
    unittest.main()
