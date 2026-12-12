"""Reviewed per-column config for the Scorecard loader (PRD 050).

One entry per stored column: its source variables, the period kind its cohort
map text must parse to, and the labels the dictionary does not carry. A label is
set only where PRD 050 or the cohort map text establishes it; None means "not
established", never a guess. Changes here are reviewed like code.

"TD" is *Technical Documentation: College Scorecard Institution-Level Data*
(June 2024).
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Column:
    name: str
    variables: tuple[str, ...]  # (PUB, PRIV) when the control splits the variable
    kind: str                   # expected period_kind
    dollar_basis: str | None = None   # 'nominal' | 'real' | 'not_dollars'
    cohort_label: str | None = None
    population_label: str | None = None
    # Measure is NSLDS, FSA or Treasury: the Department rolls it up to the
    # 6-digit OPEID (TD p. 3 and p. 41), so check 4 rule 2 applies.
    rollup: bool = False
    # Reviewed override: store with no period at all. Give the reason.
    unverified_reason: str | None = None


def _net_price(name: str, suffix: str) -> Column:
    # TD p. 14 body text and footnote 15; bracket boundaries are nominal (footnote 16).
    return Column(
        name, (f"NPT4{suffix}_PUB", f"NPT4{suffix}_PRIV"), "academic_year",
        dollar_basis="nominal",
        cohort_label="first-time, full-time undergraduates",
        population_label="Title IV federal-aid recipients; in-state only at public colleges",
    )


def _earnings(name: str, variable: str) -> Column:
    # Real dollars; the dollar year comes from the cohort map text.
    return Column(
        name, (variable,), "entry_cohort_measured", dollar_basis="real",
        population_label="federal-aid students who are working and not enrolled",
        rollup=True,
    )


def _plain(name: str, variable: str, kind: str, **kw) -> Column:
    return Column(name, (variable,), kind, **kw)


_RATE = {"dollar_basis": "not_dollars"}
_AID = {"rollup": True}

COLUMNS: tuple[Column, ...] = (
    _plain("school_name", "INSTNM", "as_of", **_RATE),
    _earnings("earnings_6yr_median", "MD_EARN_WNE_P6"),
    _earnings("earnings_8yr_median", "MD_EARN_WNE_P8"),
    _earnings("earnings_10yr_median", "MD_EARN_WNE_P10"),
    _earnings("earnings_10yr_p25", "PCT25_EARN_WNE_P10"),
    _earnings("earnings_10yr_p75", "PCT75_EARN_WNE_P10"),
    _plain("median_debt_completers", "GRAD_DEBT_MDN", "aid_cohort", **_AID),
    _plain("median_debt_noncompleters", "WDRAW_DEBT_MDN", "aid_cohort", **_AID),
    _plain("median_debt_monthly_payment", "GRAD_DEBT_MDN10YR", "aid_cohort", **_AID),
    _plain("cumulative_debt_p90", "CUML_DEBT_P90", "aid_cohort", **_AID),
    _plain("median_debt_pell", "PELL_DEBT_MDN", "aid_cohort", **_AID),
    _net_price("avg_net_price", ""),
    _net_price("net_price_0_30k", "1"),
    _net_price("net_price_30k_48k", "2"),
    _net_price("net_price_48k_75k", "3"),
    _net_price("net_price_75k_110k", "4"),
    _net_price("net_price_110k_plus", "5"),
    _plain("graduation_rate_4yr", "C100_4", "fall_cohort", **_RATE),
    _plain("graduation_rate_6yr", "C150_4", "fall_cohort", **_RATE),
    _plain("graduation_rate_8yr", "C200_4", "fall_cohort", **_RATE),
    _plain("grad_rate_pell", "C150_4_PELL", "fall_cohort", **_RATE),
    _plain("transfer_out_rate", "TRANS_4", "fall_cohort", **_RATE),
    _plain("repayment_rate_3yr", "RPY_3YR_RT", "measured_cohort", **_RATE, **_AID),
    _plain("default_rate_3yr", "CDR3", "measured_cohort", **_RATE, **_AID),
    _plain("enrollment", "UGDS", "fall_snapshot", **_RATE),
    _plain("pell_grant_rate", "PCTPELL", "academic_year", **_RATE),
    _plain("federal_loan_rate", "PCTFLOAN", "academic_year", **_RATE),
    _plain("first_generation_share", "PAR_ED_PCT_1STGEN", "aid_cohort", **_RATE, **_AID),
    _plain("median_family_income", "MD_FAMINC", "aid_cohort", **_AID),
    _plain("female_share", "FEMALE", "aid_cohort", **_RATE, **_AID),
    _plain("retention_rate_ft", "RET_FT4", "fall_cohort", **_RATE,
           cohort_label="bachelor's-seeking students"),
    _plain("carnegie_basic", "CCBASIC", "as_of", **_RATE),
    _plain("locale", "LOCALE", "as_of", **_RATE),
    _plain("endowment_end", "ENDOWEND", "fiscal_year"),
    _plain("instructional_expenditure_fte", "INEXPFTE", "mixed"),
    _plain("faculty_salary_avg", "AVGFACSAL", "academic_year"),
    _plain("historically_black", "HBCU", "as_of", **_RATE),
    _plain("predominantly_black", "PBI", "as_of", **_RATE),
    _plain("hispanic_serving", "HSI", "as_of", **_RATE),
)

BOOL_COLUMNS = ("historically_black", "predominantly_black", "hispanic_serving")

# Columns that must all carry one period (PRD 050 check 1: the five brackets).
SAME_PERIOD_GROUPS = (
    ("net_price_0_30k", "net_price_30k_48k", "net_price_48k_75k",
     "net_price_75k_110k", "net_price_110k_plus"),
)


def source_variables(columns: tuple[Column, ...] = COLUMNS) -> list[str]:
    return [v for c in columns for v in c.variables]
