# Site visual sample

The site builds these files when `DATA_ROOT/gold/site/index.json` is missing. They are real EMI publishes, not the exporter lock in `publisher/src/site/fixtures/`.

| Day | Why it is here |
| --- | --- |
| 2026-07-27 | Monday 27 July: complete day, evening spike, Unreviewed event |
| 2026-09-26 | Ordinary Saturday, 48 periods |
| 2026-09-27 | DST start, 46 periods |
| 2026-10-29 | Ordinary Thursday, 48 periods |

27 July and 26 September also carry agreed contract prices (`agreed_prices`), from the real hedge gold. 27 September and 29 October do not, so an older file still renders without the sentence.

Each day has a full fuel mix, real Otahuhu / Haywards / Benmore prices, and a complete energy-balance Sankey. 27 July keeps that day's gold episodes and the Unreviewed event. The other three days may have an empty episode list: the 28-day detector window is not in this sample.

27 July also carries a `weather` section from real gold, so its page shows the weather sentences. It also carries the real hourly weather (`weather.hourly`, from silver `weather_hourly`), so its lanes show the weather strips. The other days have none, so an older file still renders without it.

To refresh, collect and publish those dates into a local `DATA_ROOT`, then copy only the complete day files and rewrite `index.json` to list those days. If you refresh 27 July from gold, copy the day file then put this Unreviewed event back. Do not write a new one. Do not run `UPDATE_SITE_FIXTURES=1`; that updates the exporter lock, not this directory.
