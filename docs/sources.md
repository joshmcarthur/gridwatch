# Data sources: EMI access, schemas, cadence and history

Research for [issue #2](https://github.com/joshmcarthur/gridwatch/issues/2). Checked on 20 November 2026 (NZ time) against the EMI catalogue pages and the Azure blob container behind them.

**Method.** Every fact links to the page or file it came from. I listed the container with the Azure REST API and counted files, sizes and `Last-Modified` values. I read one complete recent file per dataset, plus the first lines of the earliest files, in a scratch folder. No samples are committed. **Measured** means I saw it directly. **Inferred** means I deduced it. **Unknown** says what I tried.

Shorthand: `BLOB` = `https://emidatasets.blob.core.windows.net/publicdata`, `WH` = `BLOB/Datasets/Wholesale`.

## 1. Recommended download method (all eight datasets)

**Use the public Azure blob container over HTTPS. Do not scrape the HTML catalogue pages.** Listing and download are anonymous. The pages also publish a SAS token for Storage Explorer and AzCopy; we do not need it, so keep it out of the repository.

| Check | Result (measured) | Evidence |
|---|---|---|
| Backing store | Container `publicdata` on account `emidatasets`. | [forum: access arrangements](https://www.emi.ea.govt.nz/Forum/thread/new-access-arrangements-to-emi-datasets-retirement-of-anonymous-ftp/), [EA: how to access datasets](https://www.ea.govt.nz/data-and-insights/how-to-access-our-downloadable-datasets/) |
| Listing | `GET BLOB?restype=container&comp=list&prefix=<folder>/` returns XML with `Name`, `Content-Length`, `Last-Modified`, `Etag`, `Content-MD5`. Max 5000 per call; follow `NextMarker` as `marker=`. Skip zero-byte "folder" blobs such as `.../DispatchEnergyPrices/2022`. | [example listing](https://emidatasets.blob.core.windows.net/publicdata?restype=container&comp=list&prefix=Datasets/Wholesale/DispatchAndPricing/DispatchEnergyPrices/2026/) |
| Change detection | `Last-Modified`, `ETag`, `Content-Length` on every file. `Content-MD5` only on Cleared Offers (matched my download), the hedge disclosures file (section 3.8), 262 of 351 Generation_MD files (up to 201912) and the static 2017-2018 mappings files. | list XML per dataset |
| HTTP behaviour | `If-None-Match` and `If-Modified-Since` return 304. `Range` returns 206. No gzip on the wire. Plain HTTP returns 400. | `curl` on [20261119_DispatchEnergyPrices.csv](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/DispatchEnergyPrices/2026/20261119_DispatchEnergyPrices.csv) |

Parallel download throughput is **unknown** (not tried).

**Collector rule.** List each dataset's prefix, compare `ETag` and `Last-Modified` with the manifest, download new or changed files, and store our own SHA-256. Re-list the last five days each run.

**Platform risk.** The Authority [will decommission EMI](https://www.emi.ea.govt.nz/Forum/thread/emi-retirement-and-electricity-authority-data-and-insights-hub/) (post of 29 Sep 2025) and replace it with the "Data & insights" hub on ea.govt.nz, which documents the same blob endpoint ([dispatch and pricing](https://www.ea.govt.nz/data-and-insights/datasets/wholesale/dispatch-and-pricing/)). EMI pages still return 200. Record hub URLs in the manifest. Whether the container will change at shutdown is **unknown** (the thread gives no date for the dataset move).

## 2. Summary

| Dataset | Prefix (under `WH/`) | One file covers | Format | First file |
|---|---|---|---|---|
| Dispatch Energy Prices | `DispatchAndPricing/DispatchEnergyPrices/<yyyy>/` | trading day | CSV, long | 2022-11-01 |
| Dispatch Reserve Prices | `DispatchAndPricing/DispatchReservePrices/<yyyy>/` | trading day | CSV, long | 2022-11-01 |
| Nodal Prices and Volumes | `DispatchAndPricing/NodalPricesAndVolumes/<yyyy>/` | trading day | CSV, long | 2020-09-10 |
| Cleared Offers | `DispatchAndPricing/ClearedOffers/<yyyy>/` | trading day | CSV, long | 2022-04-01 |
| Generation_MD | `Generation/Generation_MD/` | calendar month | CSV, wide (`TP1`..`TP50`) | 1997-08 |
| HVDC Flows | `Metered_data/HVDC_Flows/` | calendar month | CSV, wide (`TP1`..`TP50`) | 1996-10 |
| Mappings and Geospatial | `MappingsAndGeospatial/` | dated snapshot or static file | CSV, ZIP, PDF | static 2017/2018; snapshots from 2026-01-06 |
| Hedge arrangement disclosures | `BLOB/Datasets/Forward markets/Hedge arrangement disclosures/` | the whole history in one file, overwritten each Wednesday | CSV, long | trades from 2008-07-30 |

File names: `yyyymmdd_DispatchEnergyPrices.csv`, `yyyymmdd_DispatchReservePrices.csv`, `yyyymmdd_DispatchNodalPricesAndVolumes.csv` (extra word `Dispatch`), `yyyymmdd_ClearedOffers.csv`, `yyyymm_Generation_MD.csv`, `yyyymm_HVDC_flows.csv` (lower-case `flows`), `yyyymmdd_NetworkSupplyPointsTable.csv`. Only the meshblocks file starts with a UTF-8 byte-order mark.

**Shared cadence (measured).** Daily files for trading day D carry a `Last-Modified` of about 07:08 NZ on D+1 (the 19 Nov files: Thu 19 Nov 18:06-18:09 UTC). The pages say "made available early each morning".

**Shared revisions.** Files are overwritten in place, with no version history (measured). The pattern of `Last-Modified` values (16-19 Nov stamped on 19 Nov, 15 Nov stamped on 18 Nov) suggests a nightly job that rewrites the last four trading days (**inferred**; I saw one version of each file, so whether content changes is **unknown**). Bulk regenerations also occur (measured): 52 of 1,458 energy price files, 1,011 nodal files (Jun 2023) and 1,035 cleared offers files (Feb 2025) are stamped more than four days after their trading day.

## 3. Datasets

### 3.1 Dispatch Energy Prices

Catalogue: [EMI](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/DispatchEnergyPrices), [new hub](https://www.ea.govt.nz/data-and-insights/datasets/wholesale/dispatch-and-pricing/dispatch-energy-prices/). Example file: [20261119](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/DispatchEnergyPrices/2026/20261119_DispatchEnergyPrices.csv).

| Question | Answer |
|---|---|
| Pattern | One CSV per trading day, folder per year ("collated into a single daily CSV file, grouped by year", [page](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/DispatchEnergyPrices)). |
| Columns | `TradingDate, TradingPeriod, PublishDateTime, PointOfConnection, Island, IsProxyPriceFlag, DollarsPerMegawattHour` (NZD/MWh). Proxy flag Y means a nearby POC price was copied after an outage. |
| Resolution | Prices "at intervals ranging from one to several minutes" within a half-hour trading period. The 19 Nov 2026 file has 278 publish times, 246 POCs and 68,388 rows. `PublishDateTime` carries a NZ offset (`+13:00`/`+12:00`). The TP1 price is published at 23:59:45 the day before, so its date differs from `TradingDate`. |
| DST | 46 periods on 27 Sep 2026 ([file](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/DispatchEnergyPrices/2026/20260927_DispatchEnergyPrices.csv)), 50 on 5 Apr 2026 ([file](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/DispatchEnergyPrices/2026/20260405_DispatchEnergyPrices.csv)). |
| Quirk | `Island` is blank for some POCs on some days (`OHG1101` 19 Nov 2026, `KIW2201` 5 Apr 2026). |
| Earliest | 2022-11-01. The page says real-time pricing began on 1 Nov 2022 ([listing](https://emidatasets.blob.core.windows.net/publicdata?restype=container&comp=list&prefix=Datasets/Wholesale/DispatchAndPricing/DispatchEnergyPrices/2022/)). |
| Gap | **22 days missing: 2025-09-11 to 2025-10-02.** `20250910` and `20251003` exist; [`20250911` returns 404](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/DispatchEnergyPrices/2025/20250911_DispatchEnergyPrices.csv). Nodal and Cleared Offers have those days. Reason **unknown** (checked the [forum's latest discussions](https://www.emi.ea.govt.nz/Forum) and the retirement thread). |
| Revisions | As in section 2. These are interim prices, declared final "by 2pm the following business day" unless a pricing error claim is lodged (page). Settled prices are in a separate dataset (section 6, item 5). |
| Size | About 4.3 MB per day. |

### 3.2 Dispatch Reserve Prices

Catalogue: [EMI](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/DispatchReservePrices), [new hub](https://www.ea.govt.nz/data-and-insights/datasets/wholesale/dispatch-and-pricing/dispatch-reserve-prices/). Example file: [20261119](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/DispatchReservePrices/2026/20261119_DispatchReservePrices.csv).

| Question | Answer |
|---|---|
| Pattern | One CSV per trading day, folder per year. |
| Columns | `TradingDate, TradingPeriod, PublishDateTime, PointOfConnection, Island, FIRDollarsPerMegawattHour, SIRDollarsPerMegawattHour`. FIR is 6-second reserve, SIR is 60-second. Units are dollars per megawatt-hour. Two POCs only: `HAY2201` is always NI and `BEN2201` is always SI in the files checked (556 rows on 19 Nov; [definitions](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/DispatchReservePrices)). |
| Resolution | Publish times are irregular. On the 5 Apr, 27 Sep, 18 Nov and 19 Nov 2026 files, the median gap between publish times for one POC is 5 minutes. Gaps run from 76 seconds to 25 minutes. A trading period has 2 to 8 publish times. A price is published from about 1 minute before to 27 minutes after its period starts (5 Apr, 27 Sep, 18 Nov and 19 Nov 2026 files). |
| DST | Confirmed. 46 periods on 27 Sep 2026 and 50 on 5 Apr 2026, all present. The UTC span is 23 and 25 hours. |
| Earliest | 2022-11-01. |
| Gap | Same 22 days as energy prices (2025-09-11 to 2025-10-02). |
| Revisions | Section 2. Final prices are in a separate dataset, [Final reserve prices](https://www.ea.govt.nz/data-and-insights/datasets/wholesale/dispatch-and-pricing/final-reserve-prices/) (files unchecked). |
| Size | About 36 KB per day. |

### 3.3 Nodal Prices and Volumes

Catalogue: [EMI](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/NodalPricesAndVolumes), [new hub](https://www.ea.govt.nz/data-and-insights/datasets/wholesale/dispatch-and-pricing/nodal-prices-and-volumes/). Example file: [20261119](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/NodalPricesAndVolumes/2026/20261119_DispatchNodalPricesAndVolumes.csv).

| Question | Answer |
|---|---|
| Pattern | One CSV per trading day, folder per year, containing "all RTD cases for the preceding day" ([page](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/NodalPricesAndVolumes)). |
| Columns | 17: `TradingDate, TradingPeriodNumber, IntervalDateTime, RunDateTime, CaseTypeCode, CaseID, PointOfConnectionCode, UnitCode, PlantName, Island, LoadMegawatts, InitialMegawatts, GenerationMegawatts, LocationFactor, DollarsPerMegawattHour, IsDeadFlag, IsDisconnectedFlag`. Rows with `UnitCode` N/A are POC rows (load and price); others are generation by unit. Per the page, load is a model input and generation is the model's dispatch, not metered output. `Island` is blank on 834 of 70,558 rows. |
| Resolution | 5-minute interval. 215 POCs on 19 Nov 2026; only case type `RTD` seen. **Intervals are missing:** 278 of 288 slots on 19 Nov (04:40, 06:50, 07:55, 10:25, 10:30, 13:30, 15:00, 15:30, 15:35, 23:45). |
| Earliest | **2020-09-10**, starting mid-day at TP20 ([file](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/NodalPricesAndVolumes/2020/20200910_DispatchNodalPricesAndVolumes.csv)). No missing days to 2026-11-19. |
| Pre-Nov 2022 values | **Inferred:** the page says real-time pricing began 1 Nov 2022, so earlier files likely hold RTD schedule prices that were not settlement prices. The page does not say so directly. |
| Revisions | Section 2. |
| Size | About 11 MB per day. The largest dataset. |
| Interval time | `IntervalDateTime` is the interval start. Interval 00:00 is in period 1, and the last interval of the day, 23:55, is in the last period (checked on 18 Nov, 27 Sep and 5 Apr). `RunDateTime` is about one minute before the interval start. |
| Cases | A `CaseID` belongs to one interval. Six intervals on 18 Nov 2026 have two cases (a re-run about two minutes later). The key is `(IntervalDateTime, CaseID, PointOfConnectionCode, UnitCode)`. Without `CaseID` the key has duplicates (1,531 of 74,050 rows on 18 Nov). |
| Rows | 18 Nov 2026: 74,050 rows, 216 POCs. 181 POCs have point of connection rows. The other 35 appear only in generation rows. Generation rows carry a price, but it does not always match the point of connection row in the same run (at `WAI0331` the `HTR0` rows differ from the `N/A` row, for example 93.3355 against 93.356, in 160 run and case groups on 18 Nov). Generation rows have load 0 except 374 rows. |
| `N/A` | `UnitCode` and `PlantName` are `N/A` together, on point of connection rows only. Silver stores null. |
| Dead flag | `IsDeadFlag` and `IsDisconnectedFlag` are equal on every row of the three days checked. 288 rows on 18 Nov are `Y` (unit `PPI0`, price 0). |

#### Which price dataset to use

**Use Dispatch Energy Prices (3.1) for "the price at a node in a trading period".** Use Nodal Prices and Volumes (3.3) for load and generation by unit. The owner accepted this for now ([#9](https://github.com/joshmcarthur/gridwatch/issues/9)).

Evidence, from the files for 18 Nov 2026 (measured):

| Check | Dispatch energy prices | Nodal prices and volumes |
|---|---|---|
| POCs with a price | 246 | 216 |
| POCs in one dataset only | 30 | 0 |
| Rows | 70,848 | 74,050 |
| Price precision | 2 decimals | 4 decimals |
| Proxy flag | Yes (966 rows `Y`) | No |
| Duplicate cases for one interval | No | Yes (6 intervals) |
| File size | 4.3 MB | 12 MB |
| First file | 2022-11-01 | 2020-09-10 |

Matching rule: each dispatch row is paired with a nodal row for the same POC (any unit) from the latest `RunDateTime` at or before its `PublishDateTime`, and the pair counts only if the gap is under 5 minutes. Of 70,848 dispatch rows, 60,189 matched. Of those, about 99% have the same price once the nodal price is rounded to cents (98.9% to 99.1% with different tie-breaks). The median gap between run and publish is 38 seconds. 603 rows differ: 288 are proxy prices and 315 are not (cause unchecked, likely a re-run). The other 10,659 dispatch rows did not match: 8,640 are the 30 POCs missing from nodal, 555 are earlier than the first run for that POC, and 1,464 have a latest nodal run more than 5 minutes older, because nodal omits intervals. So the dispatch price is the published nodal price, rounded.

Reasons:

1. Dispatch covers more POCs, so a map or chart has fewer holes.
2. It is the published price, with a proxy flag that says when it was copied from a nearby POC.
3. It has no duplicate cases to resolve.
4. It is a third of the size.

Limits: dispatch prices arrive at irregular times, so [#17](https://github.com/joshmcarthur/gridwatch/issues/17) must set the rule that reaches a trading period. Nodal prices are the fallback for the 22 days missing from dispatch (2025-09-11 to 2025-10-02, outside the 12-month backfill). Nodal has no proxy flag, so a fallback price can hide a copied price.

### 3.4 Cleared Offers

Catalogue: [EMI](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/ClearedOffers), [new hub](https://www.ea.govt.nz/data-and-insights/datasets/wholesale/dispatch-and-pricing/cleared-offers/). Example file: [20261119](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/ClearedOffers/2026/20261119_ClearedOffers.csv).

| Question | Answer |
|---|---|
| Pattern | One CSV per trading day, folder per year, "all RTD cases for the preceding day" ([page](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/ClearedOffers)). |
| Columns | 15: `TradingDate, TradingPeriodNumber, IntervalDateTime, RunDateTime, CaseTypeCode, CaseID, ProductClass, PointOfConnectionCode, UnitCode, PlantName, Island, ParticipantCode, ClearedGenerationMegawatts, ClearedFIRMegawatts, ClearedSIRMegawatts`. `ProductClass` is `Injection` (22,804 rows on 19 Nov) or `Offtake` (2,111). Reserve columns are blank when none cleared. UTF-8 plant names with macrons. |
| Resolution | 5-minute RTD interval; 278 intervals, 94 units on 19 Nov. **The same slots are missing as in the nodal file.** On 19 Nov 2026 both files have the same 278 intervals, and 04:40, 06:50, 07:55, 10:25, 10:30, 13:30, 15:00, 15:30, 15:35 and 23:45 are absent from both. The two files also hold the same `IntervalDateTime`, `CaseID` and `RunDateTime` triples. |
| Earliest | **2022-04-01** (the page says RTD-derived files start before real-time pricing). Earlier final-pricing files sit in another folder, unlisted. No missing days to 2026-11-19. |
| Integrity | Serves `Content-MD5`. |
| Revisions | Section 2. A forum thread, [reconciling ClearedMW with SPD case file offers](https://www.emi.ea.govt.nz/Forum/thread/reconciling-differences-in-clearedmw-from-cleared-offers-and-offers-obtained-from-spd-case-files/), suggests the two can differ; unread. |
| Size | About 3.1-3.9 MB per day. Silver Parquet is 127-138 KB per day (19 Nov 2026: 3.8 MB CSV, 137 KB Parquet), so 12 months is about 50 MB. The size does not justify a different backfill start. |
| Interval time | `IntervalDateTime` is the interval start. Interval 00:00 is in period 1, and the last interval, 23:55, is in the last period (checked on 18 Nov, 27 Sep and 5 Apr). `RunDateTime` is usually about one minute before the interval start. Re-run cases come after it: the difference runs from -157 s to +60 s. A `CaseID` belongs to one interval. Six intervals on 18 Nov 2026 have two cases. |
| Key | `(IntervalDateTime, CaseID, ProductClass, PointOfConnectionCode, UnitCode)`. It has no duplicates on 18 Nov, 19 Nov, 27 Sep and 5 Apr. The key without `ProductClass` also has none on those days, but `ProductClass` stays in the key, because a unit could be both. |
| Products | One row holds energy and both reserve products. `ClearedGenerationMegawatts` is blank on every `Offtake` row. `ClearedFIRMegawatts` and `ClearedSIRMegawatts` are blank when none cleared. Across the four days, no row has all three blank. |
| `N/A` and blanks | `Offtake` rows have `PlantName` `N/A`. Most also have `UnitCode` `N/A` (7,187 of 8,083 across the four days checked), and the rest have a unit code such as `RHO99`. `Island` is blank on 2,217 `Injection` rows across the four days (for example the `PTA` units). Silver stores null for all of these. |

### 3.5 Generation_MD

Catalogue: [EMI](https://www.emi.ea.govt.nz/Wholesale/Datasets/Generation/Generation_MD) (new hub title "Generation output", [page](https://www.ea.govt.nz/data-and-insights/datasets/wholesale/generation/generation-output/)). Example file: [202610](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/Generation/Generation_MD/202610_Generation_MD.csv).

| Question | Answer |
|---|---|
| Pattern | One CSV per calendar month in one folder, 351 files, 1997-08 to 2026-10 with no missing month. |
| Columns | **Wide:** `Site_Code, POC_Code, Nwk_Code, Gen_Code, Fuel_Code, Tech_Code, Trading_Date, TP1..TP50`. Values are **kWh** per trading period, from metered injections mapped to plants ([page](https://www.emi.ea.govt.nz/Wholesale/Datasets/Generation/Generation_MD)). 3,104 rows, 89 plants in Oct 2026. The date header is `Trading_date` in the 1997, 2009 and 2019 files I read and `Trading_Date` from 2022. Match case-insensitively. |
| Resolution | Half-hour. `TP49`/`TP50` are blank except on 50-period days: 5 Apr 2026 has 50 values, 27 Sep 2026 has 46. `TP47`/`TP48` are also blank on the 46-period day. |
| Code vocabularies | Two in one file: `Hydro`/`HYD`, `Wind`/`WIN`, `Geo`/`GEO`, `Solar`/`SOL`, plus `ELE`/`BAT` for batteries; 1997 files use `Gas&Oil`. Newer plants use the short codes. |
| Earliest | 1997-08 ([file](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/Generation/Generation_MD/199708_Generation_MD.csv)). |
| Lag | Measured: the `202610` file is stamped 10 Nov 2026, `202608` 9 Oct, `202607` 11 Aug (all UTC), and no file exists for November. **Inferred:** metered data is 10 days to about 6 weeks behind. The page says the series "will be replaced" by a richer one; timing **unknown**. |
| Revisions | Section 2. Earlier months get re-stamped: `202609` was rewritten 17 Nov, a week after `202610` appeared. Bulk rewrites: 28 Jul 2024 (2024-01 to 06), 16 Dec 2024 (2024-08 to 11), 18 Sep 2025 (2025-07, 08). |
| Size | About 0.7-0.9 MB per month now. |
| Coverage | Plants missing, zero-filled, or defined differently from real-time dispatch (RTD). Table below. |

#### Coverage vs RTD (measured 2026-11-21)

Window: 2025-11-20 to 2026-10-31, read-only. Generation_MD versus real-time dispatch (RTD) at the same point of connection (POC). Figures are GWh in the window. Each row is one case. Missing energy is not estimated beyond the measured totals.

Generation_MD meters a station at its embedded network supply point. RTD dispatches it at the parent grid POC. Both Waipori POCs are in the South Island, so island totals are not affected.

Class: `omission` (no Generation_MD row while RTD has energy), `zero-fill` (Generation_MD row is zero while RTD has energy), `definition` (both files report the plant, but at a different POC or under a different fuel), `calibration` (Generation_MD is systematically above RTD at fully metered stations), `unresolved` (difference measured, cause unknown), `not-a-gap` (an earlier note was wrong).

| Plant / POC | Class | Generation_MD GWh | RTD GWh | Verdict | Evidence |
|---|---|---:|---:|---|---|
| Waipori `WPG0331` vs parent `HWB0331` | definition | 124.1 | 108.8 | Different POCs, not a mapping error. NSP `WPG0331` is embedded under `HWB0331`. | **Measured.** RTD at `HWB0331` is `MAH0` Mahinerangi 94.4 + `WPI0` Deep Stream 14.4. The half-hour correlation of `WPG0331` with `MAH0` is 0.90. With the `HWB0331` total it is 0.97. |
| Waipori fuel at `WPG0331` | definition | ~94 of 124.1 labelled Hydro | `MAH0` 94.4 wind | Hydro label includes Mahinerangi wind. Gold relabels plant `WPG/waipori` as wind ([#105](https://github.com/joshmcarthur/gridwatch/issues/105)). The BWK1101 row stays hydro. Generation_MD is one row, so the Deep Stream share at `WPG0331` is also labelled wind. | **Inferred** from the 0.90 correlation with `MAH0` (the split is not measured). `MAH0` is 36 MW wind. No source statement. Owner chose relabel. |
| Waipori `BWK1101` | not-a-gap | 107.1 | 105.5 (`WPI0`) | The two files match. | **Measured.** |
| Matahina `MAT1101` (`MAT0`) | omission | 0 | ~285 | Omitted from Generation_MD since about October 2021. | **Measured** unless marked. Fleet has `MAT0` (80 MW hydro) and `ANI0` Aniwhenua (25 MW) at `MAT1101`. Generation_MD has only Aniwhenua (BOPD): 139.9 GWh vs RTD `ANI0` 134.6, correlation 0.984; adding `MAT0` drops it to 0.17. No Matahina row in the 12 months of silver. Files 202001 and 202109 have `MAT,MAT1101,TRUS,matahina,Hydro`; 202112 and 202309 have none. Fleet ownership of `MAT0` changed from TRUS to CNIR on 2021-10-01. File 202110 was not fetched, so the exact month is **inferred**. Cause not documented by EMI that was found. |
| Ngawha `KOE1101` | definition | 420.6 | 221.2 (`NGB0`) | Generation_MD includes generation that was not dispatched. | **Measured** volumes. The extra energy is **inferred** from the difference. |
| Twin Rivers solar `TRS0` | omission | none | ~29 | No Generation_MD row. | **Measured.** |
| Pukenui | omission | none before 2026-04 | — | In Generation_MD from 2026-04. | **Measured.** |
| Maraetai `MTI2201` | unresolved | 830 | 911 | RTD is higher in 11 of 12 months, by 5.1% to 19.8%. In October 2026 RTD is 0.3% lower. Cause unknown. | **Measured.** |
| Glenbrook-Ohurua battery `GLB0` | omission | none | 23.2 | No Generation_MD row. | **Measured.** |
| Huntly Battery `HLY11` | omission | none | 5.5 | No Generation_MD row. | **Measured.** |
| Taiohi Solar `TOH0` at `HLY0331` | omission | none | 38.3 | No Generation_MD row. | **Measured.** |
| Kumara `KUM0661` | omission | none | 22.9 | No Generation_MD row. | **Measured.** |
| Kowhai Park Solar `ISL0661` from 2026-08-01 | zero-fill | 0 | 27.7 | Generation_MD row is zero. | **Measured.** |
| Kaiwaikawe wind `MPE1101` | zero-fill | 0 | 23.9 | Generation_MD row is zero. | **Measured.** |
| Clandeboye solar `TMK0331` | zero-fill | 0 | 10.6 | Generation_MD row is zero. | **Measured.** |
| Whitianga solar `KPU0661` | zero-fill | 0 | 41.1 | Generation_MD row is zero. | **Measured.** |
| Huntly 6 | not-a-gap | 37.2 (`huntly_p40`) | 41.0 | Present in Generation_MD. An earlier ADR note that it was absent was wrong. | **Inferred** mapping to `huntly_p40`. |
| Glenbrook Steel `GLN0332` | not-a-gap | 421 (`glenbrook_kilns`) | 275 | Present in Generation_MD. An earlier ADR note that it was absent was wrong. | **Inferred** mapping to `glenbrook_kilns`. |
| `KAW0112` | unresolved | — | +98 vs MD | RTD exceeds Generation_MD by more than 20 GWh. Not investigated further. | **Measured.** |
| `STK0661` | unresolved | — | +92 vs MD | Same. | **Measured.** |
| `MHO0331` | unresolved | — | +76 vs MD | Same. | **Measured.** |
| `HWA1102` | unresolved | — | +65 vs MD | Same. | **Measured.** |
| `TAB0331` | unresolved | — | +45 vs MD | Same. | **Measured.** |
| Large stations (example Manapouri) | calibration | 4,964 (Manapouri); window 39,243 | 4,741 (Manapouri); window 37,866 | Generation_MD is about 4% to 5% above RTD at large fully metered stations. Metered versus dispatch, cause unconfirmed. | **Measured.** Window totals include the omissions above. |

This table is the canonical list. Later ADRs cite it; they do not recopy the plants.

### 3.6 Mappings and Geospatial

Catalogue: [EMI](https://www.emi.ea.govt.nz/Wholesale/Datasets/MappingsAndGeospatial), [new hub](https://www.ea.govt.nz/data-and-insights/datasets/wholesale/mapping-and-geospatial/).

| Sub-dataset (under `WH/MappingsAndGeospatial/`) | Content | Dates |
|---|---|---|
| `NetworkSupplyPointsTable/` | CSV, 27 columns, one row per network supply point (NSP), closed ones included, with `Current flag`, `Start date`, `End date`, POC, region, island, NZTM easting/northing. 2,672 rows, 790 current, 898 POCs on 19 Nov 2026. About 440 KB. | Dated snapshots `yyyymmdd_...csv`, 186 files, **first 2026-01-06**, not every day. Older names such as `20230404_...` return 404. Stamped about 05:40 NZ. |
| `NetworkRegionShapefiles/` | 12 ZIPs (ESRI, GeoJSON, MapInfo; NZTM, WGS84) and a PDF, e.g. [WGS84 GeoJSON](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/MappingsAndGeospatial/NetworkRegionShapefiles/WGS84/GeoJSON/WGS84_GeoJSON_NRR.zip). | Static since 15 Oct 2018. |
| `NetworkRegionsToMeshblocks/` | One CSV, 2.3 MB. | Static (`20171128_...`). |

Each NSP snapshot is a full table with history in `Start date`/`End date`/`Current flag`, so the latest snapshot rebuilds history; archive every snapshot because old ones are dropped. Coverage gap: section 6, item 7.


**Files chosen for [#7](https://github.com/joshmcarthur/gridwatch/issues/7)**:

| Silver table | Source file | Gives |
|---|---|---|
| `network_supply_points` | `NetworkSupplyPointsTable/<yyyymmdd>_NetworkSupplyPointsTable.csv`, every snapshot | POC to island, network reporting region, zone and NZTM coordinates (also as WGS84 lat/lon), with validity dates. Dispatch energy prices and nodal prices join on the POC. |
| `generation_fleet` | [`WH/Generation/GenerationFleet/Existing/DispatchedGenerationPlant.csv`](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/Generation/GenerationFleet/Existing/DispatchedGenerationPlant.csv) | Plant and unit to POC, fuel, technology, operator (owner), capacity, with effective dates. Measured on 20 Nov 2026: 20 KB, 161 rows, 96 POCs, 9 fuel codes, 29 operators. Serves `Content-MD5`. The source overwrites it in place (stamped 19 Nov 2026 19:38 UTC). It is in the Generation folder, not the Mappings folder. |

Not chosen: `NetworkRegionShapefiles/` (region polygons are for the map issue) and `NetworkRegionsToMeshblocks/` (no dataset needs it). The `Proposed/` fleet files are an investment pipeline, not a mapping.

**Why 18 priced POCs have no NSP row (measured 20 Nov 2026).** None of the 18 appears in any of the 186 snapshots, closed rows included. None is in the fleet file either. The table lists network supply points, which are connections where a network or load takes energy from the grid. The 18 are grid nodes (`BEN2201`, `HAY2201`, `INV2201` and others, mostly 220 kV) that carry a price but are not such a connection (inferred; the source gives no reason). The source has no other POC table with island or coordinates: the Transmission folder holds only PDF line diagrams. The dispatch energy prices file gives an `Island` for all 18 on 19 Nov 2026. Every one of the 18 also shares its three-letter site code with an NSP POC on the same island, but we do not use that as a mapping. Another 6 priced POCs (`BPD1101`, `HWB1101`, `MDN1101`, `SWN2201`, `TMU1101`, `WAI0501`) appear only in closed NSP rows (`Current flag` 0), so a lookup that keeps only current rows loses them. So 228 of 246 resolve to an island when the lookup uses every row. Silver does not guess the other 18.

### 3.7 HVDC Flows

Catalogue: [EMI](https://www.emi.ea.govt.nz/Wholesale/Datasets/Metered_data/HVDC_Flows). Example file: [202610](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/Metered_data/HVDC_Flows/202610_HVDC_flows.csv). Checked 21 November 2026 (NZ time) with the blob listing and three files fetched anonymously (202604, 202609, 202610). Used by [#19](https://github.com/joshmcarthur/gridwatch/issues/19).

| Question | Answer |
|---|---|
| Pattern | One CSV per calendar month in one folder, 361 files, 1996-10 to 2026-10 with no missing month (measured from the listing). About 60 KB per month. No `NextMarker` on the listing. |
| Columns | `POC, Nwk_Code, Generation_Type, Trader, Unit_Measure, Flow_Direction, Status, Trading_Date, TP1..TP50`. Measured in the 202610 header. |
| Rows | Four rows per trading day: `BEN2201` and `HAY2201`, each with `X` and `I`. Measured on all 91 days of 202604, 202609 and 202610 (364 rows). `Unit_Measure` is `kWh` and `Status` is `F` on every row. |
| Meaning of the rows | `BEN2201` (Benmore) and `HAY2201` (Haywards) are the two HVDC terminals ([#7](https://github.com/joshmcarthur/gridwatch/issues/7)). `X` is offtake from the AC grid into the link. `I` is injection from the link into the AC grid. **Inferred** from the data: on 31 Oct 2026 TP1, Benmore `X` is 204.554 MWh and Haywards `I` is 198.323 MWh. The other two cells are zero. The source gives no legend in the file. |
| Resolution | Half-hour. `TP49`/`TP50` are blank on 48-period days and `TP47`..`TP50` on the 46-period day. 5 Apr 2026 has 50 values. A period can carry both directions on one POC: Benmore on 24 Oct 2026 TP27 has `X` 55,845 kWh and `I` 3,170 kWh (measured). |
| Idle periods | Zero, not blank. For example 26 Apr 2026 TP21 to TP35 are zero on all four rows (measured). |
| Disagreement | The two ends can disagree in a period. 12 Apr 2026 TP38 gives a net of +1.115 MWh at Benmore and -0.486 MWh at Haywards (measured). The cause is **unknown**. Gold marks such a period as `none`. |
| Units | kWh per period. The gold table converts to MWh. |
| Earliest | 1996-10. Not fetched. |
| Lag | Measured: the `202610` file has a `Last-Modified` of 10 Nov 2026, the same lag as Generation_MD (section 3.5). No November file exists on 21 Nov 2026. Revisions: **unknown**. |

### 3.8 Hedge arrangement disclosures

Catalogue: [hub page](https://www.ea.govt.nz/data-and-insights/datasets/forward-markets/hedge-arrangement-disclosures/). File: [`Hedge-disclosures.csv`](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Forward%20markets/Hedge%20arrangement%20disclosures/Hedge-disclosures.csv), under `BLOB/Datasets/Forward markets/`, not under `WH/`. Checked 16 December 2026 (NZ time). Used by [#266](https://github.com/joshmcarthur/gridwatch/issues/266).

A hedge contract is a deal made ahead of time to fix a price for electricity (see the glossary). Parties must report their deals to the Authority. This file lists them without names.

| Question | Answer |
|---|---|
| Pattern | One CSV. The source overwrites it in place and it holds every trade since 2008, so the 12-month backfill does not apply. The collector checks it once a day and keeps a new bronze version only when the bytes change. Silver has one partition per check date. |
| Cadence | The hub page says "We publish an updated dataset every Wednesday". The `Last-Modified` of 15 Dec 2026 23:09 UTC is Wednesday 12:09 NZ time, which agrees. A daily check gets a 304 on about six days in seven. A second run of the collector right after the first stored nothing new (measured). |
| Headers | `200`, `Content-Length` 10,204,878, `Content-MD5` served, `ETag`, `Last-Modified`. `Range` returns 206 and `If-None-Match` returns 304. |
| Size | 10 MB, 63,732 rows and 33 columns. No byte-order mark, LF line endings. 0.9 MB gzipped. About 10 MB for each weekly version, which is about 0.5 GB a year in bronze. The silver partition is 1.1 MB, so one partition a day is about 0.4 GB a year. |
| Key | `(HedgeContractID, ContractComponent)`. There are no duplicates: 63,732 keys, 61,351 contracts. `ContractComponent` is a number that stands in for the node, which the source hides. |
| Columns | `TradingDate`, `HedgeContractID`, `ContractComponent`, `InstrumentCode`, `Instrument`, `OptionTypeCode`, `OptionType`, `ContractStatus`, `EnergyTypeCode`, `VolumeTypeCode`, `FuelCode`, `Fuel`, `TechnologyCode`, `Technology`, `EffectiveStartDate`, `EffectiveEndDate`, nine Y/N flags (`OptionSwaptionFlag`, `DemandResponseFlag`, `AdjustmentClauseFlag`, `ForceMajeureClauseFlag`, `SuspensionClauseFlag`, `SpecialCreditClauseFlag`, `OtherClausesFlag`, `ISDAScheduleUsedFlag`, `ForAllTradingPeriodsFlag`), `ZoneCode`, `Zone`, `IslandCode`, `SubmittedMegawattHours`, `CalculatedMegawattHours`, `TimeWeightedDollarsPerMegawattHour`, `LoadWeightedDollarsPerMegawattHour`, `PremiumDollars`. |
| Dates | `TradingDate` is the day the deal was made, not a delivery day. It runs from 2008-07-30 to 2026-12-14. Effective start dates run from 2008-09-01 to 2065-10-01 and effective end dates from 2009-02-10 to 2065-12-31. Both dates are inclusive: `2027-04-01` to `2027-06-30` covers all of April, May and June. The fleet file (section 3.6) is different, because its end is exclusive. 184 rows have neither effective date. Most are not `Deleted`: 73 are `Not disputed` and 56 `Verified`. |
| Prices | Time-weighted price: each trading period counts the same. Load-weighted price: each period counts by its quantity. Both are in dollars per megawatt-hour. `PremiumDollars` is set on 152 rows: 64 `CfD`, 47 `C`, 28 `P`, 11 `CC` and 2 `FPVV`. |
| Blanks | `CalculatedMegawattHours` is blank on 30,684 rows: all 1,109 traded before 2010 (for example contract `12006`) and 29,575 later ones. The time-weighted price is blank on 30,771 rows and the load-weighted price on 4,487. |

**Codes (measured on 63,732 rows).**

| Column | Values and counts |
|---|---|
| `InstrumentCode` | `CfD` contract for differences 53,181; `FPVV` fixed price variable volume 6,295; `OPT` option not elsewhere specified 3,614; `C300` cap at $300 539; `C` call option 48; `P` put option 28; `FPFV` fixed price fixed volume 14; `CC` call option with a cap price 13. |
| `ContractStatus` | `Not disputed` 39,642; `Verified` 22,709; `Deleted` 840; `Unverified` 272; `Pending verification` 237; `Long term dispute` 29; `Disputed` 3. |
| `ZoneCode` | `UNI` 25,841; `LSI` 25,310; blank 4,417; `CNI` 3,501; `LNI` 3,484; `USI` 1,179. These are the same five zones as the NSP table. |
| `IslandCode` | `NI` 32,826; `SI` 26,489; blank 4,417. The blank rows are the same rows that have no zone. |
| `VolumeTypeCode` | Blank 40,793; `F` (flat) 22,384; `V` (variable, legacy contracts only) 555. |
| `EnergyTypeCode` | `N/A` 30,868; blank 30,036; `C` (consumption) 2,644; `G` (generation) 184. |

The 840 `Deleted` rows are still in the file. Silver keeps them, and gold decides whether to count them.

**Traps.**

- The text `N/A` is a published value in `EnergyTypeCode` and `FuelCode`. It is not a blank. Silver keeps it.
- `SubmittedMegawattHours` is the total for the whole contract "over all nodes for a given HedgeContractID" (hub page). It repeats on every component. Never add it up across components. `CalculatedMegawattHours` is per component.
- 184 rows have no effective dates. A filter on `start <= day <= end` drops them without a sign, so gold must decide what they mean.
- Zone and island are blank on 4,417 rows, including 679 `CfD` rows, so a count by island does not cover every row.
- Some text fields contain quoted commas (the long option descriptions). Read the file with a CSV reader, not with `awk -F,`.

**Gold use.** Gold table `hedge_price_by_island_month` gives an agreed contract price (P10, P50 and P90, in $/MWh) for each island and month, for each trading date that has a daily price summary. The rules:

- A trade is one source row. It counts when `InstrumentCode` is `CfD`, `ForAllTradingPeriodsFlag` is true, the status is not `Deleted` and the time-weighted price is set.
- Zone `UNI` is the North Island, compared with `OTA2201`. Zone `LSI` is the South Island, compared with `BEN2201`. Zones `CNI`, `LNI` and `USI` are left out. Mapping them by island moves the P50 by at most $0.9/MWh in any island-month.
- The contract covers exactly the month, or exactly the calendar quarter that holds it. Years, days, weeks and other three-month spans are left out.
- The trade was made in the 90 days before the month began. The issue proposed no lower limit. Without one, the NI September 2026 P50 is $194/MWh. With 90 days it is $72, and the month averaged $44.
- P10, P50 and P90 are `quantile_cont` over trades, one vote each. With fewer than 30 trades they are null and `enough_trades` is false. A null is "missing", never zero.
- `megawatt_hours` is the month's share of `CalculatedMegawattHours` (days in the month over days in the contract). `SubmittedMegawattHours` is never used.
- Gold reads the newest silver snapshot on or before the date. For a date before the first snapshot it reads the first snapshot, because the only snapshot is dated 2026-12-16 and every priced day in the backfill is earlier. A row can therefore show a deal disclosed after its date.

These facts shaped the rules.

- Two prices. On flat CfDs where both are set, the time-weighted and load-weighted prices differ on 24 of 28,946 rows. Every flat CfD row traded after 2024-10-24 that has a price has a time-weighted one. Before then, only 82 of 10,205 do. Gold uses the time-weighted one, which matches the day's mean in `price_daily_summary`.
- Far more trades from November 2024. Before then it holds about 40 to 450 trades a month (median about 165). From then on it holds about 950 to 1,700 a month. The file does not say why.
- Lead times differ by contract shape. For the monthly and calendar-quarter trades made before each of the 13 months, quarterly trades were made a median 205 days before the month and monthly trades 69 days (monthly means the contract starts on the first day of the month and ends on its last). Old trades carry old prices, so gold counts only trades made in the 90 days before the month began.
- 13% of flat `UNI` and `LSI` CfD rows since 2025 share trade date, period, zone, price and MWh with another row (1,693 groups). The file does not say whether they are two sides of one deal or separate deals. Gold does not remove them.
- Results on real data (367 priced days, 2025-11-20 to 2026-11-21): 209 to 294 trades in each island-month, 165,917 to 274,310 MWh.

**Licence.** CC BY 4.0, as in section 5. The parties are not named, and the Authority removes commercially sensitive data.

## 4. Backfill start dates and sizes

The owner limited the backfill to the last 12 months for now ([#13](https://github.com/joshmcarthur/gridwatch/issues/13#issuecomment-7025571389)). The default start for every dataset is 12 months before the run date. The runner computes it; it is not a fixed date. Older bronze is not deleted, and `collect --from` can fetch earlier data later.

Sizes below are derived from the measured growth per year in the blob listings (one year of files); gzip is an estimate from one sample file per dataset.

| Dataset | Raw size, 12 months | Files | Gzip (est.) | Earliest available |
|---|---|---|---|---|
| Dispatch Energy Prices | 1.5 GB | about 365 | 0.14 GB | 2022-11-01 |
| Dispatch Reserve Prices | 0.01 GB | about 365 | under 0.01 GB | 2022-11-01 |
| Nodal Prices and Volumes | 4.0 GB | about 365 | 0.5 GB | 2020-09-10 (settlement-relevant from 2022-11-01, inferred) |
| Cleared Offers | 1.3 GB | about 365 | 0.05 GB | 2022-04-01 |
| Generation_MD | 0.01 GB | 12 monthly files | under 0.01 GB | 1997-08 |
| HVDC Flows | under 0.01 GB | 12 monthly files | under 0.01 GB | 1996-10 |
| Mappings | 0.09 GB | all NSP snapshots (first 2026-01-06) and static files | 0.02 GB | 2026-01-06 |
| Hedge disclosures | 0.5 GB | one file, about 52 weekly versions | 0.05 GB | 2008-07-30 (all in one file) |
| **Total** | **about 7.4 GB** | **about 1,750** | **about 0.75 GB** | |

One 11.5 MB nodal file downloaded at about 1.6 MB/s on a single stream (one measurement), so the 12-month backfill is about 1.2 hours (nodal about 45 minutes). Growth after that is about 7.3 GB raw per year.

## 5. Licence and attribution

Website content, including these datasets, is licensed under Creative Commons Attribution 4.0 International unless an item says otherwise. You may copy, store, distribute and adapt it "as long as you attribute it to the Electricity Authority and abide by the other license terms". Logos, trade marks, site design and third-party works are excluded. The Authority accepts no liability for accuracy and may change or delete content without notice. Source: [copyright, disclaimer and transparency statement](https://www.ea.govt.nz/copyright-disclaimer-transparency/). I found no dataset-level licence text that differs ([example page](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/DispatchEnergyPrices)).

**Map coastline (LINZ, [#49](https://github.com/joshmcarthur/gridwatch/issues/49)).** The nodal price map uses a simplified coastline of the North Island, South Island and Rakiura / Stewart Island, committed as `site/src/data/nz-coastline.json`. Source family: [NZ Coastlines and Islands Polygons (Topo 1:250k)](https://data.linz.govt.nz/layer/51559-nz-coastlines-and-islands-polygons-topo-1250k/), LINZ Data Service layer 51559, mean high water, [CC BY 4.0](https://www.linz.govt.nz/products-services/data/licensing-and-using-data/attributing-linz-data). Required credit on the map page and Terms: "Contains data sourced from the LINZ Data Service licensed for reuse under CC BY 4.0". The committed file is clipped (mainland + Stewart Island; no Chatham or subantarctic islands), interiors dropped, and simplified for a national SVG. No tile server.

**Weather (Open-Meteo and Copernicus, [#271](https://github.com/joshmcarthur/gridwatch/issues/271)).** Hourly weather comes from the [Open-Meteo historical API](https://open-meteo.com/en/docs/historical-weather-api) with `models=era5`. Open-Meteo licenses its data under [CC BY 4.0](https://open-meteo.com/en/licence). Required credit, with a link, on every page that shows weather: "Weather data by Open-Meteo.com". The free tier is for non-commercial use only: no ads and no subscriptions ([terms](https://open-meteo.com/en/terms)). The underlying data is ERA5, which the Copernicus Climate Change Service (C3S) produces for ECMWF under a CC BY licence. Required credit: "Contains modified Copernicus Climate Change Service information 2026" (use the year of the data). See [ADR-0033](adr/0033-weather-era5-open-meteo.md) and [section 12](#12-historical-weather).

## 6. Surprises that change the plan

1. EMI is being decommissioned; build on the blob container and record the new hub URLs. Affects #5, #6-#12, #15.
2. Only Cleared Offers serves `Content-MD5`, so the manifest needs `ETag`, `Last-Modified`, size and our own SHA-256. Affects #5.
3. Files are overwritten in place; keep every version seen, and re-fetch the trailing five days each run. Affects #5, #13, #14, #15.
4. Dispatch energy and reserve prices miss 2025-09-11 to 2025-10-02, so completeness tracking and price charts need a fallback rule. This gap is outside the 12-month backfill from November 2026. Affects #6, #11, #14, #17, #18, #28.
5. Dispatch prices are interim; settled prices are in Final energy prices ([daily files and ByMonth back to 1996-10](https://emidatasets.blob.core.windows.net/publicdata?restype=container&comp=list&prefix=Datasets/Wholesale/DispatchAndPricing/FinalEnergyPrices/ByMonth/), about 330 KB per day), outside the six; the owner should decide on scope (issue #2). Affects #6, #17, #28.
6. Generation_MD lags metered data by weeks (see 3.5), so recent generation must come from Nodal or Cleared Offers dispatch results, which makes those two needed for the generation mix. Affects #8, #16, #20, #23, #27, #30.
7. The NSP table lacks 18 of 246 priced POCs (including `BEN2201`, `HAY2201`) and 376 of 750 current POCs have no coordinates; a location source for grid-level nodes is unknown. Affects #7, #10, #17, #32, #49.
8. Generation_MD uses two fuel-code vocabularies and a changing header case; a fuel map is needed. Affects #8, #10, #16.
9. The NSP table keeps snapshots only from 2026-01-06; archive every one from day one. Affects #5, #7, #10.
10. Nodal and Cleared Offers are 5-minute cases with missing intervals (10 of 288 on the day checked) while dispatch prices arrive at irregular times, so the silver layer needs one rule to reach trading periods. Affects #6, #9, #11, #12, #17.
11. The 12-month backfill is about 6.9 GB raw (more than half Nodal) and about 0.7 GB gzip; it takes about 1.2 hours on one stream. Affects #5, #13 and the hosting spike.
12. The backfill covers the last 12 months only (owner direction). If it is extended, start the dispatch datasets no earlier than 2022-11-01: Nodal exists from 2020-09-10 and Cleared Offers from 2022-04-01, but the settlement relevance of earlier data is inferred (see 3.3). Affects #9, #12, #13.
13. Trading days can have 46 or 50 periods (checked in energy prices, Generation_MD and cleared offers; other datasets unchecked), so never assume 48. Affects #6, #8, #9, #11, #12.
14. HVDC_Flows lags metered data by the same month as Generation_MD (the 202610 file is stamped 10 Nov 2026, section 3.7). Gold transfer is therefore a month behind. A live estimate from island residuals is 60 to 90 MW off the metered flow, so it is not used. Affects #19, #23.
15. Generation_MD and real-time dispatch disagree on several plants (section 3.5 coverage table): Matahina omitted since about 2021, Waipori metered at an embedded POC, Generation_MD about 4% to 5% above RTD at large stations. Affects #16, #20, #23, #27, #99.

## 7. Generator outage information

Research for [issue #45](https://github.com/joshmcarthur/gridwatch/issues/45). Checked on 20 November 2026 (NZ time). This is a deferred dataset ([brief §3.3](brief.md), Phase 5) and not part of the 12-month backfill. **Measured** means I saw it directly. **Unknown** says what I tried.

**Finding.** Every public outage source comes from one system: **POCP** (Planned Outage Co-ordination Process), run by Transpower as system operator. It holds planned and unplanned outages for generation, transmission, distribution and direct connections ([EA article](https://www.ea.govt.nz/news/eye-on-electricity/when-do-power-station-outages-occur), [POCP user guide](https://static.transpower.co.nz/public/bulk-upload/documents/UG-SD-989%20POCP%20User%20Guide.pdf)). I found no outage data in the [EMI datasets index](https://www.emi.ea.govt.nz/Wholesale/Datasets). WITS: not checked.

### 7.1 Sources

**EMI report [Scheduled generation outages](https://www.emi.ea.govt.nz/Wholesale/Reports/UWRCKF)**

| Question | Answer |
|---|---|
| Content | MW lost per timestamp, **aggregated** by fuel type, island, participant or outage category. No plant or unit. |
| Access | Anonymous CSV: `https://www.emi.ea.govt.nz/Wholesale/Download/DataReport/CSV/UWRCKF?DateFrom=yyyymmdd&DateTo=yyyymmdd&DateEffective=yyyymmdd&Show=GT`. `Show` is `GT`, `GI`, `P` or `OC`. Measured: HTTP 200. |
| Format | `Timestamp, SeriesCode, Series, Lost megawatts`. Codes such as `NZ_H`, `NI_H`, `CTCT`, `GEN`. |
| History | From 2003 (measured). A range in 2000-2002 returns no rows (the server falls back to 2026). Future dates return planned outages to the end of 2027. |
| As-of view | `DateEffective` shows POCP as it stood on that day (measured: accepted for 2025-01-05). |
| Cadence | Not fixed; owners can change POCP at any time ([report notes](https://www.emi.ea.govt.nz/Wholesale/Reports/UWRCKF)). |
| Licence | None stated. Site content is CC BY 4.0 (section 5); whether that covers this CSV is **unknown**. |

**POCP website** ([Operations Customer Portal](https://customerportal.transpower.co.nz/))

| Question | Answer |
|---|---|
| Content | Per-outage records for each asset, with revision history. |
| Access | Since November 2025 Guest access needs no account and allows export and attachment download ([user guide, Business Rule 4](https://static.transpower.co.nz/public/bulk-upload/documents/UG-SD-989%20POCP%20User%20Guide.pdf)). |
| Format | Web app with an export function. Export format **unknown**: the app is script-driven and I could not inspect it with `curl`. |
| History | Unknown. |
| Cadence | Updated hourly ([Transpower](https://transpower.co.nz/our-work/industry/our-grid/outage-planning)). |
| Licence | "All rights reserved" footer; no data licence found ([page](https://transpower.co.nz/system-operator/information-industry/operational-information-system/outage-planning)). |

**POCP Download API**

| Question | Answer |
|---|---|
| Content | Per-outage records. `GET https://api.transpower.co.nz/v2/so/api/pocp/data/outages`, filters `start`, `end`, `modified_since`, `category`, `grid_points`, `planning_status`. 5,000 rows per call. |
| Access | **Needs an API key from Transpower** ([user guide, section 10.3](https://static.transpower.co.nz/public/bulk-upload/documents/UG-SD-989%20POCP%20User%20Guide.pdf)). Measured: HTTP 401 without a key (the guide says 403). Key eligibility for non-participants: **unknown**, not asked. |
| Format | JSON: `block`, `grid_points`, `owner`, `owner_outage_id`, `category`, `planning`, `type`, `start`, `end`, `mw_loss`, `mw_remain`, `modified`, `pocp_int_id`. |
| History | Unknown. |
| Cadence | `modified_since` allows incremental pulls. |
| Licence | Unknown. |

Not found: a public unplanned-outage feed. Transpower lists unplanned outages on its home page and Facebook ([page](https://transpower.co.nz/our-work/industry/our-grid/outage-planning)), and owners should enter them in POCP within 24 hours where possible ([user guide, Business Rule 3](https://static.transpower.co.nz/public/bulk-upload/documents/UG-SD-989%20POCP%20User%20Guide.pdf)). The Annual Outage Plans (XLSX) on that page cover transmission only. I found no evidence of outages in real-time feeds ([Transpower live data](https://transpower.co.nz/power-system-live-data) mentions generation only).

### 7.2 Mapping to the entity model (#10)

| Level | POCP identifier | Entity-model match | Confidence |
|---|---|---|---|
| Site | `grid_points`, three letters (`SFD`) | `Site_Code` in [Generation_MD](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/Generation/Generation_MD/202610_Generation_MD.csv); first three letters of `POC_Code` (`SFD2201`) | One example checked. The other 74 `Site_Code` values: unchecked. |
| Asset | `block` (`TCC_Stn`), free text set by the owner | No EMI field. Hand-map to plant/unit (`Gen_Code`, `PlantName`, `UnitCode`). | **Inferred.** The API example pairs `TCC_Stn` with `SFD` and Contact Energy; Generation_MD has Contact's `stratford` gas plant at `SFD`. |
| Owner | `owner` name, `org_id` UUID | `ParticipantCode` (`CTCT`) in Cleared Offers. Needs a name-to-code table. | Medium |
| Fuel | Not in POCP. `category` is generation, embedded generation, transmission, distribution or direct connection. | Take fuel from the plant mapping. Filter `category` to drop embedded generation, distribution and transmission. | n/a |

A site can hold several plants (`WKM2201` has `whakamaru` and `mokai`), so a site match does not identify the unit. Capacity effect is `mw_loss` and `mw_remain`.

### 7.3 Caveats

- **Voluntary and revisable.** The EMI report says submission "is not mandatory" and owners can change entries at any time. The user guide says outages are provided as required under Code Schedule 8.3. I did not read the Code to settle which is right. Treat records as the owner's plan, not verified fact.
- **Plans move.** Only `DateEffective` (EMI) or revision history (POCP) shows what was known on a day. Our own daily snapshot is the only way to keep that history.

## 8. Transmission constraints

Research for [issue #46](https://github.com/joshmcarthur/gridwatch/issues/46). Checked on 21 November 2026 (NZ time). Binding constraints explain persistent regional price separation ([brief §3.3, §6.4](brief.md)). This is a Phase 5 dataset. **Measured** means I saw it directly. **Unknown** says what I tried.

**Finding.** There is no live CSV of binding constraints in the 12-month backfill window. EMI extracted binding and near-binding constraints from final-pricing SPD cases until **1 November 2022**. Real-time pricing ended that extract. After that date the constraint list lives inside **RTD SPD case files**. Those files are large. The brief says to use SPD **selectively** for interesting periods ([brief §3.3](brief.md), [#44](https://github.com/joshmcarthur/gridwatch/issues/44)), not to process every case.

### 8.1 Pre-RTP extract (ended 1 Nov 2022)

Catalogue: [Binding and near-binding constraints](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/Pre1November2022Archive/BindingConstraints). Blob prefix `Datasets/Wholesale/DispatchAndPricing/Pre1November2022Archive/BindingConstraints/`.

| Question | Answer |
|---|---|
| Content | One row per constraint component. Binding = non-zero `MarginalDollarsPerMegawatt`. Near-binding = zero shadow price, left-hand side within 5% or 5 MW of the right-hand side ([page](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/Pre1November2022Archive/BindingConstraints)). |
| Pattern | Daily CSV `yyyymmdd_BindingConstraints_F.csv` by year, plus annual files 2009–2021. `_F` means the SPD case is associated with final prices. |
| Columns | `ConstraintName, ConstraintType, TradingDate, TradingPeriod, ComponentType, ComponentName, ComponentCoefficient, ComponentMegawatts, LeftHandSideMegawatts, Sense, RightHandSideMegawatts, MarginalDollarsPerMegawatt` (measured on [20221031](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/Pre1November2022Archive/BindingConstraints/2022/20221031_BindingConstraints_F.csv), 125 data rows, 10 KB). |
| Types seen | `MnCnst` (market), `BrCnst` (branch). Example binding row: `BEN_HAYP2max` / `BRANCHFLOW` / `BEN_HAY2.1` at period 31, shadow $0.41385/MW (measured). |
| History | Daily files through 31 Oct 2022. **Stopped 1 Nov 2022** with real-time pricing (page). |
| In the 12-month window | None. |

This extract is useful for history before RTP. It is not a source for gold today.

### 8.2 After RTP: RTD SPD case files

Catalogue: [EMI RTD](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/CaseFiles/RTD), [hub SPD case files](https://www.ea.govt.nz/data-and-insights/datasets/wholesale/dispatch-and-pricing/spd-case-files/). Blob prefix `Datasets/Wholesale/DispatchAndPricing/CaseFiles/RTD/<yyyy>/<yyyymmdd>/`. Naming: [forum thread](https://forum.emi.ea.govt.nz/thread/spd-case-files/) (`101` = RTD).

| Question | Answer |
|---|---|
| Pattern | One ZIP per RTD case. All cases for a calendar day in one folder. Published as a batch the next morning ([RTD page](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/CaseFiles/RTD)). |
| Count and size | 29 Oct 2026: **434** ZIPs, 260–272 KB each, **114.4 MB** for the day (measured, listing). About 250 cases/day is the page's typical figure; this day was higher. |
| 12-month size | About **27 GB** raw if every RTD ZIP is kept. The 434-case day is high; a typical day is ~75 MB (section 11.3). |
| Contents | A ZIP is 16 text files. The solved case is `*.SPDSOLVED` (~714 KB uncompressed). Other files are network, market, period, logs, SFT check. |
| Constraint rows | `I,SOLUTION,CONSTRAINT` then `D,SOLUTION,CONSTRAINT` rows. Header includes `CONSTRAINTNAME, CONSTRAINTTYPE, CONSTRAINTVALUE, LOWERLIMIT, UPPERLIMIT, LOWERMARGINALPRICE, UPPERMARGINALPRICE` (measured). Types `BrCnst` and `MnCnst`. 35 constraint rows in the 00:00 29 Oct 2026 case. Both marginal prices were 0.00000 (nothing binding at midnight). |
| Cadence | Indeterminate; typically ~5-minute RTD. Count per day varies. |
| Licence | Site content is CC BY 4.0 (section 5); no dataset-level exception found. |

Sibling folders (`PRSS`, `RTDP`, `WDS`) are measured in section 11.1.

**vSPD GDX.** `Datasets/Wholesale/DispatchAndPricing/GDX/<yyyy>/Pricing_yyyymmdd.gdx`, about **40 MB per day** (measured Jan 2026 files, 36–43 MB). Binary GAMS. About **15 GB** for 12 months. Input to vSPD, not a constraint extract. Needs a GAMS/vSPD reader. Not fetched beyond the listing.

### 8.3 Not constraint lists

| Source | Why not |
|---|---|
| [Constrained on/off costs](https://www.emi.ea.govt.nz/Wholesale/Datasets/ConstrainedOnOffCostsAndAmounts) | Compensation when plant is dispatched out of merit. Last file `202202_`. Page: "The process for updating this collection is currently out of service." |
| `Transmission/PowerSystemAnalysis/` | Line-diagram PDFs, PSS/E raw cases, PowerFactory cases. Network model, not a binding list. Readme 19 KB. |
| Nodal prices and spreads | Show the **effect** of a constraint (#32). They do not name the branch or the limit. |

### 8.4 Recommendation

**Do not add a collector for BindingConstraints or for every RTD case.** The CSV extract is outside the 12-month window. A full RTD backfill is tens of gigabytes and contradicts the brief's "selectively" rule.

**Do add a targeted RTD read on [#44](https://github.com/joshmcarthur/gridwatch/issues/44), after the owner agrees:** for a flagged period (price separation, high price), fetch the one ZIP named by the `CaseID` on the row for that period (section 11.5), and read `SOLUTION,CONSTRAINT` rows whose `LOWERMARGINALPRICE` or `UPPERMARGINALPRICE` is not zero. Store the constraint name, type, value, limits and shadow price next to the observation. One interesting interval is ~264 KB, not 27 GB.

**Do not** treat island residuals, HVDC gold, or nodal spreads as a constraint dataset. They are evidence that a constraint may have bound; they are not the constraint.

**Owner question.** Approve the selective RTD path on #44, or wait? I will not collect RTD or BindingConstraints until you say so.

## 9. Hydro storage, inflows and expected water values

Research for [issue #47](https://github.com/joshmcarthur/gridwatch/issues/47). Checked on 21 November 2026 (NZ time). Hydro scarcity is a high-priority area ([brief §2.1, §3.3, §6.4](brief.md)). Native resolution is daily or weekly, not half-hourly. **Measured** means I saw it directly. **Unknown** says what I tried.

**Finding.** There is a free **annual** history of lake storage and inflows (HMD, through 31 Dec 2024). There is **no free live storage series**. The live series the Authority and Transpower plot is NZX Hydro (NIWA), which they are not allowed to republish. Expected water values are a weekly Jade model dump; the blob has 2023–2025 only (no 2026 folder on 21 Nov 2026) and the full outputs are about **19 GB**.

### 9.1 Hydrological Modelling Dataset (history)

Catalogue: [EMI HMD](https://www.emi.ea.govt.nz/Environment/Datasets/HydrologicalModellingDataset/). Blob prefix `Datasets/Environment/HydrologicalModellingDataset/`. About **68 MB** in 59 blobs (measured). Full update to 31 Dec 2024 (page still says 31 Dec 2023 in places; the folder names are `_20241231`).

| Part | Content (measured) |
|---|---|
| `3_1_Storage` | Daily lake level (m) and active storage (Mm³) for 10 lakes. Columns `Date,Time,Lake level (m),Active storage (Mm³),Active contingent storage (Mm³),QualityCode`. Pukaki: 16,438 dates, 1980-10-31 to **2024-12-31**. `FileIndex_Storage.csv` maps `SiteCode` (`TPO`, `PKI`, `TKA`, `WKA`, `HWE`, `MAN`, `TAU`, `OHA`, `WAN`, `WPU`) to island and plant group. |
| `2_Flows_20241231` | Daily `Flow (m³/s)` per site, actual and natural, from 1931. Pukaki actual inflow last date **2024-12-31** (file `SI_PKI_Actual_LakePukaki_Inflow_98614(2).csv`, 34,153 rows). |
| `3_2_Spill` | Daily spill at 25 sites. |
| Infrastructure | Scheme capacity, specific energy, consent constraints. `20241231_EnergyStorageCapacity(DerivedForScheme).csv` is 19 MB. |

The HMD report says storage is daily active volume for the ten largest lakes from 1980, and that generator data plus other sources feed it ([Report 2](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Environment/HydrologicalModellingDataset/2_Flows_20241231/HMD%20Report%202%20-%20Flow%20Series%20Description%20and%20Methodology.pdf)). Cadence is **annual**. It cannot fill a daily page for 2025–2026.

**Mapping.** `SiteCode` matches Generation_MD `Site_Code` on the examples in the index (TPO Taupo / Waikato, PKI Pukaki / Waitaki). Other codes: unchecked. Storage is Mm³, not GWh; converting needs the specific-energy series in the infrastructure folder.

### 9.2 Live storage and inflows

| Source | What I saw |
|---|---|
| [NZX Hydro](https://energy.nzx.com/) | Paid. Daily hydrological summary $650/month; database $3,500/month; SFTP CSV extra ([order form](https://assets.ctfassets.net/m5mydry9e35f/2QELuFUdQi0dj58PlkQFVp/9d5c1606f24ed5291a8b3cdb015a970a/NZX_Order_Form_-_NZX_Hydro_Data_and_Subscription_1.pdf)). NIWA-sourced. |
| EMI [RM3RAS](https://www.emi.ea.govt.nz/All/Reports/RM3RAS) | Historical electricity risk curves. Report notes: hydro storage/inflows "sourced from NZX hydro (data provided by NIWA) and is **not available for download**". Measured CSV (`Show=All`, 1.0 MB): risk-status curves, percentage risk, contingent-storage **release boundaries**, OCC triggers. No controlled-storage series. |
| [Transpower hydro information](https://www.transpower.co.nz/system-operator/notices-and-reporting/market-operations-weekly-report/hydro-information) | Weekly charts of lake levels, island storage, 7-day inflows, contingent storage. Images, no CSV (measured). |
| Authority / Transpower | Both pay for NZX and cannot republish the raw series ([forum 2019](https://forum.emi.ea.govt.nz/thread/hydro-storage-data/), [forum 2025](https://forum.emi.ea.govt.nz/thread/hydro-storage-information/)). |
| Jade `reservoirs.csv` | Weekly `INI_STATE` per lake (Mm³, [Phil Bishop](https://forum.emi.ea.govt.nz/thread/expected-water-values-reservoir-levels-data/)). Stalled after 2025 (section 9.3). |

Do not scrape the Transpower charts. They are pictures, and the underlying series is the same licensed NZX feed.

### 9.3 Expected water values (Jade)

Catalogue: [EMI](https://www.emi.ea.govt.nz/Wholesale/Datasets/Expected%20water%20values), [hub](https://www.ea.govt.nz/data-and-insights/datasets/wholesale/expected-water-values/). Blob prefix `Datasets/Wholesale/Expected water values/`. Model: [EPOC-NZ/JADE.jl](https://github.com/EPOC-NZ/JADE/) (MPL-2.0). Week 1 starts 1 January.

| Question | Answer |
|---|---|
| Years | Folders **2023, 2024, 2025** only. No 2026 folder on 21 Nov 2026 (measured listing). 2025 page stamp 26 Dec 2025. |
| Size | About **19.2 GB** in 8,995 blobs (measured). 2025 alone 4.6 GB. One week (2025 week 9) is 59 files, 96 MB, of which `tidy_results.csv` is 88 MB. |
| Compact files | `Inputs/.../reservoirs.csv` (7 lakes, `INI_STATE` Mm³). `terminal_water_value.csv` (national stored GWh vs $/MWh; week 9 ends at 4,221 GWh / $43.31). |
| Outputs | `tidy_results.csv` header `simulation,stage,year,week,type,name,demand,node,value` (measured, Range). Simulated reservoir levels and thermal use, not a one-row-per-week water value. |
| 2025 gaps | Weeks 7, 33, 37 and 46 are missing (measured week set). |

Licence: site content CC BY 4.0 (section 5). No dataset-level exception found.

### 9.4 Recommendation

Keep native resolution: **daily** HMD storage/inflows, **weekly** water values. Do not interpolate to trading periods.

**Do collect HMD** (~68 MB, annual). It is the only free catchment-level history, and `SiteCode` joins the entity model. It will not update the daily page for the current year.

**Do not collect the 19 GB Jade output tree.** If 2026 weeks appear and you want water values, keep only the small weekly inputs (`reservoirs.csv`, `terminal_water_value.csv`).

**Do not buy NZX and do not scrape Transpower** unless you say so. Live island storage in GWh is the series the brief wants for "hydro conditions", and it is the one we cannot have for free.

**Owner questions.** (1) Collect HMD for history? (2) Live storage: wait for a public series, take an NZX licence, or leave it off the daily page? (3) Extract Jade weekly inputs if/when 2026 folders appear? I will not collect HMD, Jade or NZX until you say so.

## 10. Frequency keeping and other ancillary services

Research for [issue #48](https://github.com/joshmcarthur/gridwatch/issues/48). Checked on 21 November 2026 (NZ time). Beyond reserve prices ([#11](https://github.com/joshmcarthur/gridwatch/issues/11)). **Measured** means I saw it directly.

**Finding.** Instantaneous reserve (FIR/SIR) prices are already gold. Frequency keeping is a separate daily CSV pair on the blob. Other ancillary products (constrained on/off, black start, voltage support) have **no live dataset** in the wholesale blob.

### 10.1 Already in gold: instantaneous reserve

[Dispatch Reserve Prices](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/DispatchReservePrices) — section 3.2. FIR and SIR dollars per megawatt-hour at `HAY2201` and `BEN2201`. Gold table and daily chart exist.

[Final reserve prices](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/FinalReservePrices/) — settled counterpart, about 2.7 KB per day, files named `yyyymmdd_FinalReservePrices.csv` in one flat folder (measured `20251120`, 2,659 bytes). Same role as Final energy prices (section 6, item 5). Not collected.

### 10.2 Frequency keeping

Catalogue: [EMI](https://www.emi.ea.govt.nz/Wholesale/Datasets/FrequencyKeeping), [hub](https://www.ea.govt.nz/data-and-insights/datasets/wholesale/frequency-keeping/). Blob prefix `Datasets/Wholesale/FrequencyKeeping/`. Offers are selected by the frequency-keeping selection tool **before** SPD (page).

Two products:

| Dataset | Pattern | Columns (measured, 19 Nov 2026) | 12-month size |
|---|---|---|---|
| DispatchedOffers | Daily CSV. Year folders through **2026-07-13**, then `New/2026/` from **2026-07-10** (overlap of a few days). Last file 2026-11-20. | `TradingDate, TradingPeriodNumber, TimeZoneIndicator, IntervalDateTime, SubmissionDate, SubmissionTime, SubmissionDateTime, PointOfConnectionCode, UnitCode, DispatchBlockCode, IslandCode, ParticipantCode, ParticipantShortName, Megawatts, Dollars`. POC and unit are often blank; `DispatchBlockCode` is `WTR` (SI, Meridian, 15 MW at $220) or `WTO` (NI, Mercury, 15 MW at $1,500) on that night. 128 data rows (~one selected block per island per period). | **367 files, 4.6 MB** |
| Offers | Daily CSV. `New/2026/` current. 19 Nov 2026: 5,628 rows, 796 KB. | Same keys plus `SubmissionOrder, IsLatestSubmissionFlag, Tranche, MinimumMegawatts, MaximumMegawatts`. | **370 files, 356 MB** |

The whole tree is about **1.5 GB** (measured listing). History: dispatched offers from 2005 (old header uses `DaylightSavingIndicator` instead of `TimeZoneIndicator`); offers from 2013. Licence: CC BY 4.0 (section 5).

DST: `TimeZoneIndicator` is `NZDT` on 19 Nov 2026. 46/50-period days: **unchecked**.

### 10.3 Not a live ancillary dataset

| Source | Why not |
|---|---|
| [Constrained on/off costs](https://www.emi.ea.govt.nz/Wholesale/Datasets/ConstrainedOnOffCostsAndAmounts) | Compensation, not FK. Last file `202202_`. Process out of service (section 8.3). |
| `BidsAndOffers/Offers` | Energy (and possibly reserve) offer stacks from 2013 through 2026. Cleared Offers already covers dispatched energy. Not opened. |
| Black start, voltage support, over-frequency arming | No folder under `Datasets/Wholesale/` (measured listing). |

### 10.4 Recommendation

**Do collect FrequencyKeeping DispatchedOffers** for the 12-month window (~4.6 MB). It names who kept frequency, in which island, at what MW and dollars, at trading-period grain. Join to the entity model is by `DispatchBlockCode` / `ParticipantCode`, not POC — that needs a small map (`WTR`, `WTO`, `CLU` seen in offers).

**Do not collect FrequencyKeeping Offers** unless we need the uncleared stack. 356 MB/year for a later-phase chart.

**Do not collect Final reserve prices** unless the owner wants settled FIR/SIR next to the interim dispatch prices we already publish.

**Owner questions.** (1) Collect dispatched frequency-keeping offers? (2) Offers stack too? (3) Final reserve prices? I will not add a collector until you say so.

## 11. SPD case files (selected periods)

Research for [issue #44](https://github.com/joshmcarthur/gridwatch/issues/44). Checked on 21 November 2026 (NZ time). The brief says to use SPD **selectively** for interesting periods, not every case ([brief §3.3, §13 Phase 5](brief.md)). Section 8 found post-RTP binding constraints live in these files and pointed the selective read here. [#21](https://github.com/joshmcarthur/gridwatch/issues/21) is not chosen; 27 July 2026 is the leading candidate. I listed that day's RTD folder and opened one zip covering the start of trading period 36 (17:30 NZST). I did not reconstruct the event and did not store the zips.

**Finding.** Live SPD cases are ZIPs on the blob, one per 5-minute RTD run. A typical day is ~280 ZIPs and **~75 MB**. 2026 year-to-date is **24.1 GB** (92,166 files, 1 Jan–20 Nov). Twelve months is about **27 GB** if every case is kept. One period is **one ZIP of ~264 KB**, named from the `CaseID` already on our nodal and cleared-offer rows. The solved file names binding constraints and the interval offer stack; gold prices, spreads and reserve prices do not.

### 11.1 Where they are published

Catalogue: [EMI CaseFiles](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/CaseFiles), [hub SPD case files](https://www.ea.govt.nz/data-and-insights/datasets/wholesale/dispatch-and-pricing/spd-case-files/). Naming: [forum thread](https://forum.emi.ea.govt.nz/thread/spd-case-files/) and [EA APIs and tools](https://www.ea.govt.nz/data-and-insights/tools-and-apis/). Blob prefix `Datasets/Wholesale/DispatchAndPricing/CaseFiles/`. Four live folders (measured listing):

| Folder | What | History (measured) | Size |
|---|---|---|---|
| `RTD/<yyyy>/<yyyymmdd>/` | Real-time dispatch. Source of dispatch prices when present ([RTD page](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/CaseFiles/RTD)). | Day folders **2022-10-24 to 2026-11-20**. 2023–2025 complete. 2022 has 69 days (from 24 Oct). | See 11.3 |
| `PRSS/<yyyy>/<yyyymmdd>/` | Short price-responsive schedule. Fallback prices when RTD is missing (page). | 2023–2026. 2026 has the same 324 day folders as RTD. | 20 Nov 2026: **48** ZIPs, ~1.51–1.54 MB each, **73.0 MB**. CCC `130`. |
| `RTDP/` | RTD for pricing: add shed load back when scarcity pricing is activated ([RTDP page](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/CaseFiles/RTDP)). | One test file `20220902`. **No 2026 folder.** The page: scarcity pricing has not been activated since real-time pricing. | 238 KB |
| `WDS/` | Weekly dispatch, static research dump (hub). | 2024–2026. Last file 1 Oct 2026. 1,039 ZIPs. | **43.3 GB**, ~40–46 MB each. CCC `120`. |

Pre-RTP **final pricing** cases (`CCC` `111`) sit in `Datasets/Wholesale/DispatchAndPricing/Pre1November2022Archive/CaseFiles/<yyyy>/`, year folder not day folder ([archive page](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/Pre1November2022Archive/CaseFiles)). First 2009 file is 12 Aug 2009 (~6.2 MB). 2022 files are ~6.4 MB, stamped 3 Nov 2022. Adding stopped 1 Nov 2022 (page). Outside the 12-month window. Full archive size **unchecked**.

vSPD GDX is a separate tree (section 8.2), not a case file.

### 11.2 Format and how to pick one ZIP

A case is `MSS_{CaseID}_0X.ZIP`. `CaseID` is `DD` + `CCC` + `YYYY` + `MM` + `HHHH` + `NNN`: UTC day (not zero-padded), case type (`101` = RTD), UTC year, month, `HHMM` of the interval, three random digits ([forum](https://forum.emi.ea.govt.nz/thread/spd-case-files/)). The **folder** is the NZ trading date, which can differ from the UTC day in the name (midnight NZ is still the previous UTC day).

`CaseID` on Nodal Prices and Volumes and Cleared Offers **is** that string. Measured: fixture `171012026111100394` (18 Nov 2026 00:00 NZDT) is [MSS_171012026111100394_0X.ZIP](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/CaseFiles/RTD/2026/20261118/MSS_171012026111100394_0X.ZIP), 272,346 bytes. `Range: bytes=0-0` returns 206 (`Content-Range bytes 0-0/272346`). `If-None-Match` on the ETag returns 304. The zip serves `Content-MD5`.

The ZIP has **16** text files (both cases opened). Do not commit them.

| Member | Role (measured) |
|---|---|
| `*.SPDSOLVED` | Solved outputs. 18 Nov 00:00: 728 KB uncompressed, 65 KB in the zip, 3,192 lines. Header `TIMEPERIODLENGTH` is **5**. |
| `*.PERIOD` | Interval inputs, including the offer stack. 27 Jul 17:30: 136 KB, 1,438 lines. |
| `*.MDBCTRL` | Control. `STUDYMODE` 101, `INTERVALDURATION` 5, `SHADOWANDREDUCEDDATA` **0** (no reduced-cost columns). Generation time. |
| `*.MSSMKT`, `*.MSSMOD`, `*.MSSNET`, `*.DAILY` | Market/network model. `MSSNET` is the large one (~796 KB uncompressed). |
| `*.SFTCHECK`, `*.LOG`, `*.aieperf` | Security-constraint check, solver logs, timings. |

`SPDSOLVED` record types (27 Jul 17:30 and 18 Nov 00:00, same set): `SOLUTION,CASE`, `ISLAND`, `BUS`, `PNODE`, `BRANCH`, `CONSTRAINT`, `TRADERPERIOD`, `HVDC_DISPATCH`, `RISKSETTER`, plus empty RAS/voltage stubs. `PERIOD` has `MSSDATA,BIDSANDOFFERS` (tranche MW and `$/MWh`) and `MSSDATA,TRADERPERIODS` (`MWMAX`, ramp rates).

### 11.3 Size and history (RTD)

| Day | ZIPs | Bytes | Notes |
|---|---:|---:|---|
| 27 Jul 2026 | 287 | 75.4 MB | Leading #21 candidate. 259–267 KB each. 284 unique UTC times, 3 re-runs (`0255`, `0550`, `1400`). ~4 of 288 five-minute slots missing. Stamped 27 Jul 20:09 UTC (next morning NZ). [listing](https://emidatasets.blob.core.windows.net/publicdata?restype=container&comp=list&prefix=Datasets/Wholesale/DispatchAndPricing/CaseFiles/RTD/2026/20260727/) |
| 29 Oct 2026 | 434 | 114.4 MB | Section 8 day. High. |
| 18 Nov 2026 | 288 | 77.5 MB | Fixture `CaseID` day. |
| 20 Nov 2026 | 273 | 72.7 MB | Latest complete day on 21 Nov. |
| 20 Nov 2025 | 277 | 72.0 MB | Inside the 12-month window. |
| 1 Nov 2022 | 287 | 70.6 MB | RTP start. |
| 24 Oct 2022 | 281 | 69.2 MB | First RTD day on the blob. |

2026 YTD (324 days): **92,166** files, **24.08 GB**, min 246 KB, max 784 KB (measured listing). Mean **~74 MB/day**. Twelve months **inferred** at 365 × 74 MB ≈ **27 GB**. Section 8's ~42 GB/year used the 114 MB 29 Oct day; that count is not typical. The [RTD page](https://www.emi.ea.govt.nz/Wholesale/Datasets/DispatchAndPricing/CaseFiles/RTD) says typically about 250 cases/day; recent days are 273–288 plus re-runs.

Licence: site content is CC BY 4.0 (section 5); no dataset-level exception found.

### 11.4 What a case adds for a #21-style event

Gold already has dispatch energy prices, island spreads, FIR/SIR prices, 5-minute cleared MW and nodal generation/load. Those are not why we would open a case. The case adds the **solve**:

| Fact | Where in the ZIP | In gold today? |
|---|---|---|
| Binding constraint **name**, type (`BrCnst`/`MnCnst`), value, limits, shadow price | `D,SOLUTION,CONSTRAINT` where `LOWERMARGINALPRICE` or `UPPERMARGINALPRICE` is not zero (section 8.4) | No. Spreads show the effect, not the name. |
| Offer stack used in the solve (tranche limit and price) | `D,MSSDATA,BIDSANDOFFERS` in `*.PERIOD`. 27 Jul 17:30: 601 rows, 187 energy (`ENOF`) tranches, 111 units, mean 1.68 tranches. | No. Full offer CSVs are deferred ([brief §3.3](brief.md)). |
| Cleared MW **and** cleared offer price, ramp-binding flags | `D,SOLUTION,TRADERPERIOD`. 111 `ENOF` rows. `PRICECLEARED` is the offer price that cleared, not the nodal price. `UPRAMPRATEBINDING` / `DNRAMPRATEBINDING`. | Cleared MW yes (Cleared Offers). Offer price and ramp-binding no. |
| Island residual, risk setter, HVDC pole dispatch vs limit | `SOLUTION,ISLAND` (`RESIDUAL`, `RISKNODESIXSEC`), `SOLUTION,RISKSETTER`, `SOLUTION,HVDC_DISPATCH` | Residual is gold energy-balance, not the SPD residual. HVDC gold is monthly metered, not 5-minute pole. Risk setter no. |
| Energy scarcity in the interval | `SOLUTION,PNODE` / `ISLAND` `ENSHORTFALL`; `PERIOD` scarcity factors. RTDP would exist if scarcity **pricing** ran; it does not (11.1). | No. |

Opened the 17:30 NZST case on 27 Jul 2026 ([MSS_271012026070530407_0X.ZIP](https://emidatasets.blob.core.windows.net/publicdata/Datasets/Wholesale/DispatchAndPricing/CaseFiles/RTD/2026/20260727/MSS_271012026070530407_0X.ZIP), 264,029 bytes) as a schema check, not an event write-up. 34 constraint rows; four with non-zero shadow. Two look like **penalty duals** (`DCSmax` at $650,000 with upper limit 0; several `MW_Min` rows on 18 Nov at ±$700,000). Two look economic: `DCP2Nmax` at 420 MW, shadow $1.86/MW (HVDC pole 2 north; `HVDC_DISPATCH` has `BEN2201 P2N` = 420 MW) and frequency-keeping `FK_WTO_CTRLMAX` / `FK_WTR_CTRLMAX` (same block codes as section 10). `ENSHORTFALL` was 0 in this interval. `SHADOWANDREDUCEDDATA` is 0, so a "marginal unit" is inferred from offer tranches plus `PRICECLEARED` and nodal price, not from an LP reduced-cost column.

### 11.5 Smallest fetch for one period

1. From nodal or cleared offers (already collected), take `TradingDate` and `CaseID` for the interval. If two cases share the interval, keep the latest `RunDateTime` (same rule as gold, [#9](https://github.com/joshmcarthur/gridwatch/issues/9)).
2. `GET BLOB/Datasets/Wholesale/DispatchAndPricing/CaseFiles/RTD/{yyyy}/{yyyymmdd}/MSS_{CaseID}_0X.ZIP` (~264 KB). Do not list the whole day unless `CaseID` is missing.
3. Unzip `*.SPDSOLVED` and `*.PERIOD` only. Skip `MSSNET`.
4. Keep `D,SOLUTION,CONSTRAINT` rows whose shadow is not zero and not a round penalty ($650,000 / $700,000 seen). Keep `D,MSSDATA,BIDSANDOFFERS` energy tranches and `D,SOLUTION,TRADERPERIOD` `ENOF` rows (`MWCLEARED`, `PRICECLEARED`, ramp flags). Optionally `ISLAND`, `RISKSETTER`, `HVDC_DISPATCH`, `PNODE.ENSHORTFALL`.

One flagged **interval** is ~264 KB. One flagged **trading period** is up to six intervals plus re-runs, about **1.6 MB**. One interesting **day** is ~75 MB, not 27 GB.

### 11.6 Recommendation

**Do not add a collector for RTD, PRSS, RTDP, WDS or the pre-RTP archive.** A 12-month RTD backfill is about 27 GB and contradicts the brief.

**Do add a targeted reader, after the owner agrees and after #21 is chosen:** resolve `CaseID` from the gold/silver row for the flagged interval, fetch that ZIP only, and parse the constraint and offer records above. Store the constraint name, type, limits and shadow price, plus the offer tranches and `PRICECLEARED` of units that look marginal, next to the observation.

**Do not** treat gold prices, spreads or reserve prices as a substitute for the case. They are the outcome. The case is the named constraints and the stack that produced them.

**Owner question.** Approve a later targeted reader (not a collector) once #21 is chosen, or wait? I will not fetch RTD in the pipeline until you say so.

## 12. Historical weather

Research spike. Checked on 16 December 2026 (NZ time). No code. **Measured** means I made the call and saw the result. **Unknown** says what I tried. Calls were made from a scratch folder; no samples are committed.

**Finding.** Use **Open-Meteo's archive API with `models=era5`**, fetched in **GMT**. It is free for a non-commercial site, needs no key, and returns hourly ERA5 reanalysis on a 0.25° (~25 km) grid, **6 days behind** (measured). Nine points for a full year cost about 95 weighted calls and about 3 MB of JSON. EMI has no weather data (only the HMD under `Datasets/Environment/`, section 9).

### 12.1 Sources

| Source | Licence and attribution | Access, limits, cost | Delay | Resolution | Verdict |
|---|---|---|---|---|---|
| [Open-Meteo historical API](https://open-meteo.com/en/docs/historical-weather-api) | CC BY 4.0 ([licence](https://open-meteo.com/en/licence)). Credit "Weather data by Open-Meteo.com" with a link, where the data shows. Free tier is non-commercial only: no ads, no subscriptions; donations are allowed ([terms](https://open-meteo.com/en/terms)). | No key. Free: 600 calls/min, 5,000/h, 10,000/day, 300,000/month ([pricing](https://open-meteo.com/en/pricing)). **Measured:** headers `X-RateLimit-Limit: 600`, `X-RateLimit-Window: 60`. Calls are weighted (12.4). | **Measured:** `era5` last value 10 Dec on 16 Dec. Docs say 5 days. | **Measured:** hourly, 0.25° cells. ERA5 from 1940. | **Use.** |
| [ERA5 via Copernicus CDS](https://cds.climate.copernicus.eu/datasets/reanalysis-era5-single-levels?tab=overview) | CC BY. Credit "Contains modified Copernicus Climate Change Service information [year]". | Free account, token in `~/.cdsapirc`, licence accepted by hand per dataset. Queued requests. GRIB or NetCDF; the [point timeseries](https://cds.climate.copernicus.eu/datasets/reanalysis-era5-single-levels-timeseries?tab=overview) dataset also gives CSV. | ERA5T about 5 days; final ERA5 2–3 months later. | Same grid as Open-Meteo. | Fallback only. **Unknown:** not measured, needs an account. |
| [Earth Sciences NZ DataHub](https://data.niwa.co.nz/pages/clidb-on-datahub) (replaced CliFlo, closed 31 Oct 2024) | Custom [licence](https://niwa.co.nz/about-niwa/datahub-non-commercial-use-licence). No passing data or large extracts to third parties without written consent (cl. 2a, 3a). Summary "reports" allowed (cl. 3b). Credit plus a disclaimer (cl. 8). | Account. Hourly and daily station data $0 non-commercial. One download is one parameter at one station for the whole record; no date range. VCSN 5 km grid $100. | About 1 month. | Station points, hourly or daily. | **Do not use.** Licence blocks a public lake; delay too long. **Unknown:** not measured, needs an account. |
| [MetService Point Forecast API](https://data.metservice.com/product/point-forecast-api) | No data licence on the page. | Paid, units = requests × variables × points. Keeps only 5 days of history; longer archives by quote. | Forecast, not history. | Points. | **Do not use.** |
| [ECan rainfall](https://www.ecan.govt.nz/data/rainfall-data), Waikato RC | ECan API: free, no sublicensing, credit "This work uses data sourced from Environment Canterbury" ([terms](https://apidevelopers.ecan.govt.nz/terms)). Waikato RC: two terms pages conflict (CC BY 4.0 vs written consent). | ECan API needs an account; the terms list no rainfall API. | **Unknown.** | Gauges, event-based. | Later option for real catchment rain. Not checked further. |

### 12.2 Open-Meteo traps (measured)

1. **Time zone.** With `timezone=Pacific/Auckland`, a July day comes back with `utc_offset_seconds: 46800` (+13, today's NZDT). Wellington GMT `2026-07-14T11:00` = 13.2 °C is returned as local `2026-07-15T00:00`. NZST is +12, so it should be `2026-07-14T23:00`: one hour wrong all winter. The DST-start day 2026-09-27 returns 24 hours, not 23. **Rule:** always request `timezone=GMT` and build NZ days ourselves (ADR-0003 time columns).
2. **Model mix.** The default `best_match` fills the last 6 days with ECMWF IFS (9 km) and blends ERA5-Land. On 15 July 2026 at Wellington, `best_match` gave 15.0 °C, `era5` 15.2 °C and `era5_land` 13.8 °C at the same hour. **Rule:** pin `models=era5` so one series is one model. `era5_land` (0.1°) has no 100 m wind (measured: nulls).
3. **Grid snap.** The API returns the cell it used. The cell can be offshore. Wellington snaps to −41.25, 175.0 at 3 m; Mākara snaps to −41.25, 174.5 at 0 m (Cook Strait). Store the returned cell, not the asked point.

### 12.3 Places

Each point answers one grid question. Coordinates are my approximate picks; the cell is **measured** (returned by a 9-point `era5` call, July 2026).

| Point | Question | ERA5 cell (lat, lon) and returned elevation | Tie to the entity model |
|---|---|---|---|
| Auckland | Temperature → demand | −36.75, 174.75, 35 m | Island `NI` (`grid_load_day`) |
| Wellington | Temperature → demand | −41.25, 175.0, 3 m | Island `NI` |
| Christchurch | Temperature → demand; solar | −43.5, 172.5, 11 m | Island `SI`; Kōwhai Park Solar `ISL0661` (150 MW) |
| Manawatū | Wind → wind output | −40.25, 175.75, 399 m | Tararua `TWC2201`/`LTN0331`/`BPE0331`, Te Rere Hau `TWC2201`, Turitea `LTN2201`, Te Āpiti `WDV1101`: about 527 MW |
| Mākara | Wind → wind output | −41.25, 174.5, 0 m | West Wind `WWD1102`/`WWD1103`, Mill Creek `WIL0331`: 220 MW |
| Southland | Wind → wind output | −46.0, 169.0, 92 m | Kaiwera Downs `KIW2201`/`GOR0331`, White Hill `NMA0331`: 256 MW |
| Pukaki / Aoraki | Rain → South Island hydro inflow | −43.75, 170.0, 2076 m | HMD `PKI` (section 9.1) |
| Taupō | Rain → Waikato hydro inflow | −39.0, 176.0, 659 m | HMD `TPO` |
| Waikato | Solar irradiance | −37.5, 175.5, 163 m | Tauhei Solar `WHU1101` (147 MW) |

**Elevation correction (16 Dec 2026, #271).** The elevation in the first version of this table was wrong at five points (Manawatū 309 m, Southland 184 m, Pukaki 831 m, Taupō 356 m, Waikato 38 m). The returned `elevation` is Open-Meteo's 90 m terrain height at the **requested** point, not the height of the cell. Open-Meteo uses it to choose the cell and to adjust temperature. The cells above are unchanged. The requested coordinates are in `publisher/src/weather-points.ts`. The collector does not send `elevation=nan`: it moves Christchurch to another cell and gives 4.97 °C on 26 Jul 2026, which breaks the check in 12.6.

MW figures are fleet `NameplateMegawatts` (`generation_fleet` bronze, measured). Demand points tie to the island, not a POC: `grid_load_day` is by island, so a city temperature sits next to an island load.

**Caveats.** A 25 km cell is a weak proxy for a catchment. July 2026 rain in the Pukaki cell was 323 mm (measured), but inflow depends on snow, the whole catchment and lake operation. Rain sentences must say "rain near Aoraki", never "inflow". The Mākara cell is at sea, so its wind is not ridge-top wind. Wind output follows roughly the cube of wind speed and stops in storms, so do not state a linear link.

### 12.4 Granularity

ERA5 is **hourly**. Temperature and wind are values at the hour. Precipitation and radiation are totals or means over the preceding hour (Open-Meteo convention). Each UTC hour covers two trading periods. Keep the hourly series. Join to periods on the UTC hour. Do not interpolate (brief §5 "multiple time resolutions"; section 9.4).

An NZ trading day is 23, 24 or 25 UTC hours. Day values (mean temperature, mean wind, rain sum) come from those hours. **Measured:** Wellington, NZ day 26 Jul 2026 = UTC 25 Jul 12:00 to 26 Jul 11:00, 24 hours, mean 7.3 °C. The UTC-day `daily` mean for 26 Jul was 6.5 °C. Do not use Open-Meteo's `daily` aggregates for NZ days.

**Hour labels (#271).** Silver labels each hour by its start ([ADR-0033](adr/0033-weather-era5-open-meteo.md)), so an hour counts on the NZ date of its start. The figures in 12.4 and 12.6 group hours by the source time, which is the end of the hour. Under the silver rule, Christchurch on 26 Jul 2026 averages 2.57 °C, against 2.65 °C by end time. Both support "2.6 °C". Gold day means can move by about 0.1 °C against these figures.

### 12.5 Cost

| Job | Calls (weighted) | Size |
|---|---|---|
| One point, 12 months, hourly, 4 variables | **Measured:** 10.4 calls, 339 KB JSON, 14 s | 8,760 rows |
| Backfill, 9 points, 12 months | About 95 calls. Under the 600/min limit. | About 3 MB JSON bronze; well under 1 MB Parquet (inferred) |
| 30-year normal, hourly, 4 variables | **Measured (16 Dec 2026):** one point for 30 years costs 313 calls, 9.6 MB, 81 to 120 s. Nine points for one year cost 94 calls, 2.9 MB, 34 s. | Once. 30 yearly calls for 9 points: about 2,823 calls, about 87 MB, about 20 minutes. |
| Daily run, 9 points, last 14 days | About 9 calls (one multi-point call; 3 points for one day measured at 3.0) | A few KB a day |

Re-reading 14 days each run catches late ERA5T values. **Unknown:** whether Open-Meteo replaces ERA5T with final ERA5 after 2–3 months. The bronze manifest (ADR-0004) would see a changed file; a monthly re-read of the last 90 days would cover it for about 20 calls.

**Normals (#272).** `weather_normals` is fetched once for each point list: 30 calls, one NZ year each, 1991 to 2020, with the same request as the hourly series, so the cell and elevation match. One call for 30 years of one point is at the 120 s limit of `archiveFile`, so the calls are by year. A month normal is the mean of the NZ day values in that NZ month. The weekly rain normal is the mean of the 7-day sums that end in that month. Silver holds the 108 normals (nine points by 12 months), not 2.4 million hourly rows. Bronze keeps the raw responses ([ADR-0005](adr/0005-dataset-pattern.md)). The rules are in the doc comments of `collector/src/open-meteo/weather-normals.ts` and `publisher/src/silver/weather-normals.ts`.

### 12.6 What a day page could say

Real numbers for Sunday 26 July 2026 (NZ day, measured):

1. **"Christchurch averaged 2.6 °C on Sunday, about 4 °C colder than a normal July day. South Island grid load ran 12% above a usual Sunday."** Needs: ERA5 hourly temperature at the Christchurch cell; a 1991–2020 ERA5 July normal at that cell (measured 6.4 °C); gold `grid_load_day` against the same-weekday 8-week median (measured SI +12.4%, NI +18.7% with Wellington 2.7 °C below its 10.0 °C normal). The two facts sit side by side. The page does not say cold caused the load.
2. **"Wind in Manawatū averaged X km/h, about half its usual; wind farms made Y% of a usual day."** Needs: ERA5 100 m wind at the Manawatū cell, a baseline (30-year month normal or recent weeks), gold wind generation by fuel. Not yet computed.
3. **"Little rain fell near Aoraki this week: X mm, against about Y mm in a normal December week."** Needs: weekly rain sum at the Pukaki cell and its 30-year normal. Weekly, because one day of rain at one cell is too noisy for a clear statement.

**Dropped.** "Wind dropped at 5:30 pm and the price spiked": hourly, 25 km data cannot place a half-hour event. A solar irradiance sentence: measured solar output already says it more directly, and one cell cannot speak for a fleet spread from Northland to Canterbury.

### 12.7 Recommendation

**Use Open-Meteo `era5`, in GMT, for the nine points above.** Keep hourly values. Build NZ days from UTC hours. Pin the model. Store the returned cell. Compute a 1991–2020 normal once per point. Credit Open-Meteo and Copernicus on every page that shows weather.

**Do not use** DataHub (licence), MetService (no history) or CDS (same data, harder access) unless Open-Meteo goes away.

**Owner questions.** (1) Accept Open-Meteo `era5` as the weather source? (2) Keep all nine points, or start smaller (three demand points only, or drop the solar point)? (3) Use 1991–2020 ERA5 as "normal", or a shorter recent window like the demand baseline (`demand_deviation_baselines`, last 8 weeks)? (4) Confirm the site stays non-commercial (no ads, no subscriptions); otherwise Open-Meteo needs a paid plan. (5) Section 9 says HMD runs to 31 Dec 2024; it now runs to 31 Dec 2025. Fix that in a separate change? I will not add a weather collector until you say so.
