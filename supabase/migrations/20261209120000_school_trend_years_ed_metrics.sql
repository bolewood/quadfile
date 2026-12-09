-- PRD 042: early decision counts in the shared trend projection.
--
-- The Early Index trend chart compares 2019-20 with 2025-26. The Index itself
-- reads school_browser_rows, which holds 2024-25 onward only, so the older
-- year's C21 counts need a public home. tools/trends/build_school_trend_years.ts
-- writes them from the same reading the acceptance-rate page uses
-- (acceptance-history.ts: readC21Counts + saneEdCounts), only beside C1 counts
-- that passed the hub gate (gate_reason 'c21_with_c1').
--
-- Contract pinned by web/src/lib/trend-years.test.ts against
-- TREND_METRIC_KEYS in web/src/lib/trend-years.ts.

alter table public.school_trend_years
  drop constraint school_trend_years_metric_key_valid;

alter table public.school_trend_years
  add constraint school_trend_years_metric_key_valid check (metric_key in (
    'admit_rate',
    'enrolled_share',
    'applicants',
    'admitted',
    'enrolled',
    'sat_25',
    'sat_75',
    'sat_submit_rate',
    'act_25',
    'act_75',
    'act_submit_rate',
    'retention_rate',
    'sticker_price_in_state',
    'sticker_price_out_of_state',
    'avg_need_grant',
    'avg_net_price',
    'earnings_10yr_median',
    'ed_applicants',
    'ed_admitted'
  ));
