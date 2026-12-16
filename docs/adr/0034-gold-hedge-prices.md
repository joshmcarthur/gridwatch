# ADR-0034: Gold agreed contract price per island and month

- Status: Accepted
- Date: 2026-12-16

Builds on [ADR-0006](0006-mapping-datasets-snapshots.md) (snapshots), [ADR-0011](0011-gold-table-pattern.md) (gold tables) and [ADR-0012](0012-gold-prices.md) (percentiles). Issues [#265](https://github.com/joshmcarthur/gridwatch/issues/265) and [#267](https://github.com/joshmcarthur/gridwatch/issues/267).

## Context

Hedge contracts fix a price ahead of time. The Authority's disclosure file lists every deal (see [sources 3.8](../sources.md#38-hedge-arrangement-disclosures)). The site will show what the market agreed to pay for a month before it began, next to what the month cost. Gold must give that number for each island and month, with a spread: P10, P50 and P90.

The file gives no ready answer. These facts decide the rules (measured on the 16 December 2026 snapshot, 63,732 rows):

- **Many shapes.** A flat contract for differences (CfD) can cover a day, a month, a quarter, a year or longer. Since mid-2024, 12,742 flat live CfD rows are monthly and 16,229 are for a calendar quarter. Calendar-year rows number 53, and other shapes 268.
- **Lead times differ.** For the trades that fit the 13 months in the table (monthly or calendar-quarter, made before the month began, no time limit), quarterly trades were made a median 205 days before the month (p90: 451 days). Monthly trades (start on the first day of the month, end on its last): median 69 days (p90: 137). The price depends on when the trade was made. For NI September 2026, trades made 0 to 3 months before had a P50 of $72/MWh. Trades made 12 to 18 months before had about $245.
- **Far more trades from November 2024.** Before then it holds about 40 to 450 trades a month (median about 165). From then on it holds about 950 to 1,700 a month. The file does not say why.
- **Two prices.** On flat CfDs where both prices are set, the time-weighted and load-weighted prices differ on 24 of 28,946 rows. Before 2024-10-25, only 82 of 10,205 flat CfD rows have a time-weighted price. Every flat CfD row traded after that date that has a price has a time-weighted one.
- **Two quantities.** `submitted_megawatt_hours` is the total for the whole contract and repeats on every component. All 29 multi-component CfDs repeat it. Example: contract `1686515` has submitted 18 and calculated 9 on each of its two components.
- **Possible duplicates.** 13% of flat UNI and LSI CfD rows since 2025 share trade date, period, zone, price and MWh with another row (1,693 groups). The file does not say whether these are two sides of one deal or separate deals.
- **Zones match the nodes.** In silver NSP, `OTA` sites are in zone `UNI` and `BEN` is in `LSI`. Every `UNI` row has island NI and every `LSI` row has island SI.

## Decision

### The table

Gold module `gold_hedge_prices` writes `hedge_price_by_island_month`. A partition is one trading date. It has two rows: NI and SI. Each row is for the month that holds the trading date.

| Column | Meaning |
|---|---|
| `trading_date`, `island`, `zone_code`, `point_of_connection` | The date, the island, its hedge zone (`UNI` or `LSI`) and the node to compare with (`OTA2201` or `BEN2201`). |
| `delivery_month` | First day of the month. |
| `snapshot_date` | The disclosure snapshot that was read. |
| `trade_count`, `megawatt_hours` | Trades counted, and the month's share of their MWh. |
| `enough_trades` | True when `trade_count >= 30`. |
| `p10_price`, `p50_price`, `p90_price` | Dollars per megawatt-hour. |
| `analysis_version`, `inputs_sha256`, `inputs_complete` | The gold stamp (ADR-0011). |

Both islands always have a row. An island with no trades has `trade_count` 0. The unit is $/MWh, the same as `price_daily_summary.mean_price`. Display code converts to cents per kWh (1c per kWh is $10/MWh, ADR-0029).

### Which dates, and which snapshot

- The first input is gold `price_daily_summary`. It sets the dates: every date that has a daily price summary. A month is never in the future.
- The second input is silver `hedge_disclosures`. It reads the newest snapshot on or before the date, or the first snapshot for an earlier date. The input type has `partitionKey: "snapshot_date"` for this (ADR-0011 amendment).
- The first-snapshot fallback is needed. The only snapshot is dated 2026-12-16 and all 367 priced days in the backfill are earlier. Without the fallback, the backfill has no rows. ADR-0008 gives the same fallback to the fleet file.
- The fingerprint holds the snapshot date and its hash, so `snapshot_date` is never stale. A new snapshot rebuilds the dates on or after it, and no others.

### Which trades count

A trade is one source row (one contract component). It counts when all of these hold:

1. **Instrument.** `instrument_code` is `CfD`, `for_all_trading_periods` is true, and `contract_status` is not `Deleted`. Other statuses count (Not disputed, Verified, Pending verification, Unverified, Disputed, Long term dispute). Peak-only, FPVV and options do not count.
2. **Price.** The time-weighted price is set. It matches the day's time-weighted mean in `price_daily_summary`. Rows with no price do not count.
3. **Place.** Zone `UNI` is NI and zone `LSI` is SI. Zones `CNI`, `LNI` and `USI` are left out. They are not near the reference node. Mapping them by island moves the P50 by at most $0.9/MWh in any island-month. Rows with no zone have no dates and no price in practice, so they fall out.
4. **Shape.** The contract covers exactly the month, or exactly the calendar quarter (Jan to Mar, Apr to Jun, Jul to Sep, Oct to Dec) that holds it. Both dates are inclusive (ADR-0006). Years, multi-year contracts, other three-month contracts, days and weeks are left out.
5. **Time.** The trade was made on or after 90 days before the month began, and before the month began (`LOOKBACK_DAYS = 90`).

The 90-day limit is new. The issue proposed "before the month began" with no lower limit. Without a limit, old trades dominate. For NI September 2026, the P50 with no limit is $194. With 90 days it is $72. The month averaged $44. The spread without a limit measures when people traded, not how much they disagreed. With the limit, each island-month still has 209 to 294 trades in this backfill.

Trades made after the month began are not counted. They are not agreed in advance. In the real file, contract `1686746` is for December 2026 and was traded on 2026-12-08.

### Percentiles and the minimum

- P10, P50 and P90 are `quantile_cont` over trades, one vote each. It is the method of `price_distribution` (ADR-0012): linear interpolation between ranks. One large trade cannot move the result. A weighted percentile on MWh moves the P50 by about $2 at the median, and by $14 at most (NI August 2026).
- With fewer than 30 trades (`MIN_TRADES`), the three percentiles are null and `enough_trades` is false. With 30 trades, P10 and P90 each rest on about three trades at each end. "Missing" is never a number. This follows `baseline_ready` in `gold/observation.ts`.
- All 26 island-months in this backfill have enough trades. The limit and the price rule matter for older history. Before 2024-10-25, only 82 of 10,205 flat CfD rows have a time-weighted price. So every island-month before December 2024 has fewer than 30 trades (at most 10) and is missing. December 2024 is the first month with enough (68 for SI, 75 for NI).

### MWh

`megawatt_hours` is the sum of `calculated_megawatt_hours × days in the month ÷ days in the contract`. A monthly contract adds its whole value. A quarterly contract adds the month's share. The sum is null when no counted trade has an MWh value. On a daylight-saving day, the share is off by one hour. `submitted_megawatt_hours` is never used.

### Constants

`LOOKBACK_DAYS` and `MIN_TRADES` are in `gold/hedge-prices.ts`. Change them only with a bump of `ANALYSIS_VERSION`.

## Results on real data

The module was run on the real 2026-12-16 snapshot and the real gold `price_daily_summary` (367 days, 2025-11-20 to 2026-11-21). The table gives the last priced day of each month. The snapshot is the same for every day, so the values do not change within the month. Prices are $/MWh. "Month avg" is the mean of the daily mean price at the reference node (OTA2201 for NI, BEN2201 for SI), over the days that have prices. "P50, no limit" counts every trade made before the month began.

| Month | NI n | NI P10 / P50 / P90 | NI month avg | NI P50, no limit | SI n | SI P10 / P50 / P90 | SI month avg | SI P50, no limit |
|---|--:|---|--:|--:|--:|---|--:|--:|
| 2025-11 | 290 | 70 / 134 / 166 | 47 (11 days) | 140 | 294 | 52 / 100 / 150 | 35 (11 days) | 117 |
| 2025-12 | 273 | 57 / 78 / 137 | 17 | 127 | 288 | 46 / 68 / 126 | 5 | 106 |
| 2026-01 | 213 | 72 / 120 / 165 | 4 | 167 | 267 | 58 / 103 / 137 | 2 | 139 |
| 2026-02 | 209 | 71 / 141 / 181 | 51 | 176 | 281 | 37 / 94 / 133 | 38 | 139 |
| 2026-03 | 229 | 65 / 122 / 175 | 152 | 173 | 251 | 47 / 99 / 147 | 142 | 142 |
| 2026-04 | 254 | 158 / 185 / 208 | 102 | 219 | 283 | 139 / 165 / 191 | 99 | 191 |
| 2026-05 | 254 | 116 / 191 / 212 | 80 | 219 | 288 | 110 / 170 / 198 | 74 | 191 |
| 2026-06 | 244 | 100 / 161 / 206 | 41 | 218 | 273 | 90 / 148 / 192 | 35 | 191 |
| 2026-07 | 221 | 89 / 139 / 185 | 65 | 218 | 257 | 77 / 123 / 165 | 44 | 191 |
| 2026-08 | 217 | 65 / 104 / 144 | 85 | 210 | 259 | 49 / 90 / 133 | 62 | 183 |
| 2026-09 | 221 | 53 / 72 / 99 | 44 | 194 | 270 | 41 / 58 / 94 | 23 | 165 |
| 2026-10 | 236 | 40 / 49 / 64 | 56 | 88 | 222 | 27 / 36 / 58 | 23 | 81 |
| 2026-11 | 258 | 43 / 53 / 64 | 69 (21 days) | 80 | 250 | 27 / 34 / 48 | 18 (21 days) | 73 |

December 2026 has no row yet. The prices end on 2026-11-21. It gets a row on the first December day with prices. `megawatt_hours` runs from 165,917 (NI February 2026) to 274,310 (SI February 2026) per island-month.

## Consequences

- **A month's value can change within the month.** Later snapshots add late disclosures and deletions. This is the point-in-time rule of ADR-0006.
- **A row where `snapshot_date` is after `trading_date` shows what was disclosed later.** It is not what a reader could see on that day. Every row in the current backfill is like this. Later disclosures and deletions within the window are included.
- **Possible duplicate trades are not removed.** The file does not say if they are one deal. Removing exact repeats (same trade date, effective dates, zone, price and calculated MWh) would move the P50 by up to $8/MWh (SI August 2026: 82 instead of 90). This is an open risk.
- **Months before December 2024 are missing.** Older rows have only a load-weighted price (rule 2).
- **A quarterly price averages three months.** It blurs the seasons. Monthly contracts alone would still give 109 to 159 trades per island-month, but the P50 would move by up to $23/MWh (SI March 2026: 121 instead of 99). The issue proposed both shapes.
- **The site export does not change.** [#268](https://github.com/joshmcarthur/gridwatch/issues/268) and [#269](https://github.com/joshmcarthur/gridwatch/issues/269) add the day field and the chart. A 12-month chart can read the row of the latest priced day of each month.
- **A new gold input type.** `GoldInput` can read the newest silver snapshot on or before a date (ADR-0011 amendment). The evidence builder uses the same helper.
