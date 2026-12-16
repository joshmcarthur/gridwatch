# ADR-0033: Hourly ERA5 weather from Open-Meteo

- Status: Accepted
- Date: 2026-12-16

## Context

The site wants to set weather beside grid facts: a cold day beside a high load, a calm day beside low wind output, a dry week beside hydro. [#270](https://github.com/joshmcarthur/gridwatch/issues/270) is the parent issue. The research is in [sources section 12](../sources.md#12-historical-weather). EMI has no weather data. This ADR records the weather source and the rules that every weather table depends on.

## Decision

**Source (proposed owner decisions from #270, taken as accepted until the owner changes them).**

1. The source is the Open-Meteo historical API with `models=era5`.
2. Nine points. If the work must shrink, the solar point (Waikato) goes first.
3. A "normal" is the 1991 to 2020 ERA5 same-month value at the same cell.
4. The site stays non-commercial: no ads, no subscriptions. The Open-Meteo free tier forbids commercial use. Otherwise Open-Meteo needs a paid plan.
5. Every page that shows weather credits Open-Meteo and Copernicus ([sources section 5](../sources.md#5-licence-and-attribution)).

**Dataset.** The dataset ID is `weather_hourly`. It follows [ADR-0005](0005-dataset-pattern.md). The collector archives the JSON response into bronze with `archiveFile` ([ADR-0004](0004-bronze-archive-and-manifest.md)). Silver is `silver/weather_hourly/trading_date=YYYY-MM-DD/data.parquet`.

**Request pin.** Every call sends `models=era5` and `timezone=GMT`. It never sends `timezone=Pacific/Auckland`, because that gives the wrong UTC offset for most of the year. It never sends `models=best_match`, because that mixes models. Both are measured in sources 12.2. It sends no `daily` variables, because Open-Meteo day values are for UTC days, not NZ days. Gridwatch builds NZ days from the UTC hours. The values stay hourly and are not interpolated.

**Returned cell and elevation.** Silver stores the cell that Open-Meteo returned, not the requested point. `elevation_metres` is the returned `elevation`: the 90 m terrain height at the requested point, not the height of the cell. Open-Meteo uses it to choose the cell and to adjust temperature. So the requested point is part of the series, and every weather table must use the same requested points. A change of cell shows in silver.

**Points.** The nine points are a constant in `publisher/src/weather-points.ts`. The collector imports the constant with a relative path, as `updater/main.ts` already imports the collector and publisher. So the request and silver read one list.

**Hour labels ([ADR-0003](0003-time-column-naming.md)).** The source time `T` is the end of the hour. `event_start_utc = T - 1 h` and `event_end_utc = T`. Precipitation and radiation are the total or mean of that hour. Temperature and wind are values at `event_end_utc`. `trading_date` is the NZ date of `event_start_utc`. An NZ day has 23, 24 or 25 rows for each point. One hour holds two trading periods, so a trading period joins to the hour on `date_trunc('hour', period start)`, and an hour's rain counts on the day it fell.

## Consequences

- Weather sits in the lake from a free source, with the returned cell, so a change of cell shows.
- Each response object holds `generationtime_ms`, which differs on every call, so no two responses have the same bytes. Each daily run stores one new 14-day bronze file of about 130 KB (measured 16 Dec 2026), about 47 MB a year, even when no value changed, and republishes 14 small partitions. A re-run on the same day stores another file. A change in ERA5T values shows in silver, not in the manifest status.
- A date that is still null after 14 days stays `missing` until a manual `collect --from` run, because the manifest lists it as held.
- **Unknown:** whether Open-Meteo replaces ERA5T with final ERA5 after 2 to 3 months. This is not handled. A manual `collect --from` run re-reads any range.
- A date with no completeness row is written as `complete` by `fillHeldCompleteness` for a dataset without `countsTradingPeriods`. That only happens after `_completeness` is deleted. We accept it.
- The site work must add the Open-Meteo and Copernicus credit to every page that shows weather.
- A change to the site's model, such as ads or subscriptions, needs a paid Open-Meteo plan.
