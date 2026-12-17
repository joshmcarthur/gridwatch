# ADR-0014: Site JSON contract and export

- Status: Accepted
- Date: 2026-11-20

## Context

The site must read prepared data and must not query the lake ([brief 4.2 and 9.3](../brief.md)). [#24](https://github.com/joshmcarthur/gridwatch/issues/24) defines the file the site reads. The file for one trading day carries generation by fuel, regional prices and spreads, daily summaries, the completeness of each input, and provenance. The site and the publisher must change independently, so the file needs a contract that both sides check. [ADR-0001](0001-typescript-monorepo-and-data-layers.md) keeps the publisher and the site in one repository with no shared package. [ADR-0010](0010-completeness.md) and [ADR-0011](0011-gold-table-pattern.md) define the completeness words and the gold rules that the file reports.

## Decision

- **Layout.** The publisher writes `gold/site/days/YYYY-MM-DD.json` for each gold trading date and `gold/site/index.json` for the list of days. The types live in `publisher/src/site/contract.ts`. The site imports types and the assert helpers through the `exports` entry `@gridwatch/publisher/site-contract`. It does not import exporter or gold code. No shared package.
- **Runtime check.** `assertSiteDay` and `assertSiteIndex` check the shape of every file. They are hand-written, so the contract adds no dependency. The exporter calls `assertSiteDay` before it writes a day, so a bad day fails the run and is not published. The site calls `assertSiteIndex` when it loads the index at build time, so a bad index fails the build.
- **One file per day, columnar.** Arrays hold one value for each period of the day. Every such array has the length of the period axis, which is 46, 48 or 50 (DST-safe). A row object per value would be larger and harder to chart.
- **Sections are always present.** `generation` and `prices` each have a `state`: `complete`, `incomplete` or `missing`. An input with no gold is written as `missing` with empty arrays. It is never left out. Section `state` is `incomplete` when gold says `inputs_complete` is false, or when any input dataset is not `complete` in `_completeness`. The second check does not depend on how gold sets its flag.
- **Missing periods.** Generation lists the periods with no fuel row. Prices list the periods where any reference node has no price. A section can be `incomplete` with no missing periods, for example when the input status is `partial` but every period has data.
- **Datasets.** `datasets` lists each silver dataset that a section reads, with its `_completeness` status, missing periods and provenance. A dataset with no row reads `missing`.
- **Totals (provisional).** `generation.totals` sums the island rows. Battery is reported apart and is not in the primary total. `unmapped` is in the primary total. This follows [ADR-0011](0011-gold-table-pattern.md) while the national-total question is open. The per-island series stay, so a change to the rule edits only `publisher/src/site/export-generation.ts`.
- **Order.** `prices.nodes` follow `REFERENCE_NODES` and `prices.spreads` follow `SPREAD_PAIRS`, north to south. The order does not depend on the order of the gold files.
- **Rounding.** Megawatt-hours and megawatts keep 3 decimals. Prices and spreads keep 2 decimals. Silver holds kWh, so the 3 decimals lose nothing. Units are in the field names, and the price is $/MWh.
- **No run timestamps.** A day has no `generated_at` or `processed_at`. A repeat export writes the same bytes.
- **Rebuild.** `export_sha256` in each index entry is the held version. It hashes the export version, the contract version, the gold fingerprint of each section and the full `_completeness` status of each input dataset. A day is rebuilt when its held version differs from the wanted one. `EXPORT_VERSION` in `export.ts` is bumped by hand when the export logic changes, like `ANALYSIS_VERSION`. `--from` and `--to` limit only which days rebuild. The manual rebuild is `publisher --force --dataset site_days`.
- **The index.** It lists every gold trading date, even outside a `--from` and `--to` range. It is written last, through a temporary file and a rename. A day that leaves gold drops out of the index. Its file stays on disk. `latest_complete` gives, for each silver dataset in the registry (partition root not set), the latest trading date whose `_completeness` status is `complete`, or null. Gold datasets are not in it. `latest_complete_sections` gives, for `generation`, `prices`, `reserves`, `sankey`, `episodes` and `nodal_map`, the latest index day whose section state is `complete`, or null. `sankey`, `episodes`, `reserves` and `nodal_map` on the index are optional so older files still validate.
- **Extension points.** `reserves`, `sankey`, `observations`, `episodes`, `events` and `nodal_map` are optional. A consumer treats absence as "not built". Adding an optional field is not a breaking change. A breaking change bumps `SITE_CONTRACT_VERSION`, and that rebuilds every day. Each event carries `review_status`.

### Amendment (#36): detected episodes

Amended 2026-11-21. The exporter writes an `episodes` section on every day. The contract version stays 1. `EXPORT_VERSION` is 3.

- **Shape.** `items` is the day's grouped observations ([ADR-0021](0021-episodes.md)), highest severity first: id, times, member count, observation types, islands, severity. A quiet day is `complete` with an empty list. A day with no gold `episode_days` row is `missing`, never invented.
- **`complete` on the day.** Still generation and prices only.
- **Index.** `sections.episodes` and `latest_complete_sections.episodes` are optional so older files still validate.

### Amendment (#29): reserve prices

Amended 2026-11-22. The exporter writes a `reserves` section on every day. The contract version stays 1: the field was already an optional extension. `EXPORT_VERSION` is 4.

- **Shape.** One row per reserve class (`FIR`, then `SIR`) and island (`NI`, then `SI`, null last): daily mean, min and max price in $/MWh, periods present and expected, rows present, and `inputs_complete`. Empty when the section is missing. Period prices stay in gold; the site file carries the daily row only.
- **State.** `missing` when gold has no `reserve_by_class_island_period` partition. It is never zeros. `incomplete` when gold `inputs_complete` is false, or when `dispatch_reserve_prices` is not `complete` in `_completeness`. `complete` otherwise.
- **`complete` on the day.** Still generation and prices only. Reserves do not take part.
- **Index.** `sections.reserves` and `latest_complete_sections.reserves` are optional so older files still validate.

### Amendment (#97): energy balance and HVDC transfer

Amended 2026-11-21. The exporter writes a `sankey` section on every day. The contract version stays 1: the field was already an optional extension. `EXPORT_VERSION` is 2.

- **Shape.** Per island (`NI`, then `SI`): generation, HVDC import, grid load (modelled), residual, residual as a percent of load, and `inputs_complete`, in MWh for the day. Link losses sit on the section, not on an island. Residual keeps its sign. Units are in the field names.
- **State.** `missing` when gold has no `energy_balance_period` partition (the HVDC month lag, or any other missing input of the balance). It is never zeros. `incomplete` when gold `inputs_complete` is false. `complete` otherwise. The energy-balance inputs are gold tables, so they have no `_completeness` row of their own.
- **No invented transfer.** HVDC gold without an energy-balance row does not fill the section. The site shows "not published yet".
- **`complete` on the day.** Still generation and prices only. Sankey follows the HVDC month lag, so a recent day can be complete for generation and prices while sankey is `missing`.
- **Provenance.** Each section records `analysis_version`, `inputs_sha256`, `silver_tables` and `gold_tables`. Each dataset records its `bronze_sha256s`.

## Consequences

- The site builds against one file shape, and a contract change shows in the diff of the committed sample days (`site/fixtures/`). The exporter lock on trimmed silver is a separate file in `publisher/src/site/fixtures/`.
- A gold fix reaches the site only when `ANALYSIS_VERSION` changes, as for the other gold tables.
- The index grows by about 0.2 KB for each day. It is one file, so a long backfill makes it large. If it reaches a few hundred KB, a later issue shards it by year.
- `totals` may change when the national-total question is settled. That change is a rule change in `export-generation.ts`, not a contract change.
- The validator is hand-written. A schema file is a separate decision if the site needs one.
- A day in the last month of the HVDC lag has `sankey.state = missing`. The site must not treat that as zero transfer.

### Amendment (#49): nodal price map

Amended 2026-11-22. The exporter writes a `nodal_map` section on every day. The contract version stays 1. `EXPORT_VERSION` is 5.

- **Shape.** `pocs` is every priced POC with WGS84 coordinates: code, lat, lon, island, period prices, proxy periods. `unlocated` is every other priced POC, with a blank location on the table. Coordinates join at export from silver `entity_points_of_connection`. Gold `nodal_price_periods` has no lat/lon.
- **State.** `missing` when gold has no `nodal_price_periods` partition. `incomplete` when gold `inputs_complete` is false or an input dataset is not `complete`. `complete` otherwise.
- **`complete` on the day.** Still generation and prices only.
- **Index.** `sections.nodal_map` and `latest_complete_sections.nodal_map` are optional so older files still validate.
- **Do not grow `prices.nodes`.** That array stays the three reference nodes. The site prices section still reads only `PRICE_SECTION_TABLES`.

### Amendment (#170): episode highlights

Amended 2026-11-23. Each episode item may carry `highlights`: one row per observation type, the member with the highest severity. The row has the observation type, the place (`point_of_connection`, or `pair_from` / `pair_to` for a spread), the island, the measured value, and the baseline. Older JSON omits the field. The contract version stays 1. `EXPORT_VERSION` is 6 so published days rebuild.

### Amendment (#202): per-period reserve prices

Amended 2026-11-23. Each `ReservesClassDay` may carry `price`, an array of $/MWh aligned to `SiteDay.periods`, null where silver has no row. The contract version stays 1. `EXPORT_VERSION` is 7.

- **Optional.** Older files omit `price` and still validate. New exports always write it.
- **Supersedes** the #29 note that the site file carries the daily row only. Daily min/mean/max stay. Period prices are now on the class as well as in gold.
- **Missing.** A day with no gold partition is still `missing` with empty `classes`. It is never zeros.

### Amendment (#198): plants on the generation section

Amended 2026-11-23. `generation.plants` is optional. The contract version stays 1. `EXPORT_VERSION` is 9 so published days rebuild with plant rows.

- **Shape.** One row per plant for the day: id, name, fuel, island, megawatt-hours, average megawatts. From gold `generation_by_plant_day`. Sorted by fuel, then megawatt-hours descending, then plant id.
- **Absence.** An older day file omits the field. The site treats that as missing-data. The exporter writes an empty array when the generation section is missing or the gold plant-day table is absent.
- **`complete` on the day.** Still generation and prices only. Plants do not take part.

### Amendment (#42): published events

Amended 2026-11-23. The exporter writes an `events` section on every day. The contract version stays 1. `EXPORT_VERSION` is 10.

- **List.** `is_candidate` on `episode_scores` is the event list. There is no second filter and no allow-list.
- **Shape.** Each item is a ranked candidate that has a stored narrative: episode times and types, `review_status` (default `unreviewed`), the three prose fields, claims with source path and confidence, the daily-page path, and the evidence window (reference-node prices and North Island 60-second reserve). `checkNarrative` warns; it does not omit the item.
- **State.** `missing` when gold has no `episode_ranking_days` partition. `incomplete` when that stamp has `inputs_complete` false. `complete` otherwise. A candidate with no narrative is omitted. It is not invented. Missing narratives do not fail the export.
- **`complete` on the day.** Still generation and prices only.
- **Index.** `sections.events` and `latest_complete_sections.events` are optional so older files still validate.
- **Rebuild.** The day hash includes the ranking parquet bytes and the narrative JSON files for the date, so a later narrative rebuilds the day.

### Amendment: generation.source

Amended 2026-11-23. `generation.source` is optional: `metered` or `dispatch`. The contract version stays 1. `EXPORT_VERSION` is 11 so published days rebuild.

- **Absence.** An older day file omits the field. The site treats that as metered Generation_MD.
- **Dispatch.** Gold built the mix from nodal unit megawatts because that day's Generation_MD partition was absent. The exporter lists the dispatch inputs (`nodal_prices_and_volumes`, `entity_units`, `entity_points_of_connection`) so a complete nodal day is a complete generation section. Energy balance and the Sankey stay on the HVDC month lag.
- **`complete` on the day.** Still generation and prices only.

### Amendment: half-hourly cable

Amended 2026-11-25. Each `SankeyIsland` may carry `hvdc_import_by_period`: the MWh the island received over the HVDC link in each half-hour, negative when it sent, aligned to `SiteDay.periods` and null where gold has no value. It comes from gold `energy_balance_period`, so the half-hours sum to the day's `hvdc_import_megawatt_hours`. The contract version stays 1: the field is optional. `EXPORT_VERSION` is 12 so published days rebuild.

- **Absence.** An older day file omits the field. The site then draws the cable as the day's average.
- **Sent and arrived.** The sending island's value is what it put on the cable. The receiving island's value is what arrived, after link losses. The day page uses the sent figure for the arrow and the cable lane, and both figures in the totals sentence.

### Amendment: weather next to grid load and wind output

Amended 2026-12-17. The exporter writes an optional `weather` section on every day. The contract version stays 1. `EXPORT_VERSION` is 14 so published days rebuild.

- **Shape.** Numbers only, with the unit in the field name. `temperature[]` (`point_id`, `name`, `island`, `celsius`, `normal_celsius`, `difference_celsius`), `wind[]` (`point_id`, `name`, `kilometres_per_hour`, `normal_kilometres_per_hour`, `difference_percent`), `rain_week[]` (`point_id`, `name`, `days`, `millimetres`, `normal_millimetres`, `difference_percent`), `grid_load[]` for NI and SI (`island`, `megawatt_hours`, `usual_megawatt_hours`, `difference_percent`) and `wind_generation` (the same three numbers for both islands together, or null). Each row has `inputs_complete`. A normal is the 1991 to 2020 month normal ([ADR-0033](0033-weather-era5-open-meteo.md)). A usual comes from a gold baseline: `demand_deviation_baselines` for grid load, `fuel_generation_change_baselines` for wind output. The site writes the sentences.
- **State.** `missing` when gold has no `weather_by_point_day` partition, with empty arrays and `wind_generation` null, never zeros. Otherwise `complete` or `incomplete` from the stamp. `datasets` is empty: every input is gold.
- **Validation.** A row with `inputs_complete` true must have every number.
- **`complete` on the day and the index.** Unchanged. `weather` is not in `SECTIONS`. It does not take part in `complete`, and `sections` and `latest_complete_sections` have no entry for it. The versions of its gold inputs enter the day hash, so a late weather fill rebuilds the day.
- **Absence.** An older day file omits the field. The site then shows no weather.
- **Hourly series.** `weather.hourly` is optional. It has one entry for each of the nine points: `point_id`, `name`, `question` (`temperature`, `wind`, `rain` or `solar`), the requested `latitude` and `longitude`, and four arrays (`temperature_celsius`, `wind_kilometres_per_hour`, `rain_millimetres`, `sun_watts_per_square_metre`). Each array has one value for each hour of the NZ day: 23, 24 or 25, half the periods. Hour `k` (0 based) covers periods `2k + 1` and `2k + 2`. A null is a gap, never a zero. The exporter reads silver `weather_hourly` directly: the gold day table already folds the silver version into its `inputs_sha256`, so a late silver fill still rebuilds the day. `silver_tables` lists `weather_hourly`. `EXPORT_VERSION` is 16.
- **How the site draws it.** The site holds each value across its hour and never draws a value between two hours. Weather is grey ink, so colour stays with the grid fuels. A day whose hours do not match its half-hours shows no weather. Every page that shows weather credits Open-Meteo and Copernicus ([ADR-0033](0033-weather-era5-open-meteo.md)).

### Amendment (#268): agreed contract prices

Amended 2026-12-17. The exporter writes an optional `agreed_prices` section: for each island, P10, P50 and P90 of the prices agreed before the day's month began, in $/MWh. The contract version stays 1. `EXPORT_VERSION` is 15, so published days rebuild.

- **Absence.** An older day file omits the field. A day with no gold partition has state `missing` and no islands, never zeros.
- **Null is missing.** An island with `enough_trades` false has null prices, never a number.
- **Not part of `complete`.** The section is not in `sections` or `latest_complete_sections`.
- **Rebuild.** The section is in the day hash through its gold `inputs_sha256`, so a change in the underlying data rebuilds the day.
