import {
  WEATHER_NORMALS_PERIOD,
  WEATHER_POINTS_DATE,
} from "../../../publisher/src/weather-points.ts";
import { archiveFile, type ManifestRecord, readManifest } from "../archive.ts";
import { weatherUrl } from "./weather-hourly.ts";

export const DATASET = "weather_normals";
const HUB_URL = "https://open-meteo.com/en/docs/historical-weather-api";

export interface CollectOptions {
  bronzeDir: string;
  /** Override for tests. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

export interface CollectResult {
  records: ManifestRecord[];
  /** Always empty: the source has no list of dates. */
  missing: string[];
  /** One entry for each chunk that failed, labelled by the NZ dates passed to `weatherUrl`. The run continues. */
  failed: Array<{ date: string; error: string }>;
}

/**
 * One call for each NZ year of the normal. Each call is a UTC year, and the UTC days meet and
 * do not overlap, so every UTC hour is in exactly one file. `weatherUrl` takes NZ dates and
 * starts one UTC day before `from`, so each range is the UTC start plus one day, to the UTC
 * end. The first call starts at UTC 1990-12-31, the day NZ 1991-01-01 begins in.
 */
export function weatherNormalsRanges(): Array<{ from: string; to: string }> {
  const first = Number(WEATHER_NORMALS_PERIOD.from.slice(0, 4));
  const last = Number(WEATHER_NORMALS_PERIOD.to.slice(0, 4));
  const ranges: Array<{ from: string; to: string }> = [];
  for (let year = first; year <= last; year++) {
    const utcStart = year === first ? `${year - 1}-12-31` : `${year}-01-01`;
    ranges.push({
      from: Temporal.PlainDate.from(utcStart).add({ days: 1 }).toString(),
      to: `${year}-12-31`,
    });
  }
  return ranges;
}

/**
 * Archive the 1991 to 2020 hourly ERA5 of the nine points into bronze, in 30 calls one after
 * the other. Every record lists only the snapshot date. A call is skipped when the manifest
 * already holds its URL for that date, because no two responses have the same bytes and a
 * repeat would store 30 new files. So the fetch runs once, and again only when the points
 * change.
 *
 * One call for each year, because one point for 30 years takes 81 to 120 s, at the 120 s
 * limit of `archiveFile`. Nine points for one year take about 34 s (measured 16 Dec 2026).
 * The 30 calls cost about 2,823 weighted calls and 87 MB, once. There is no pacing: one call
 * at a time stays near 190 weighted calls a minute, under the limit of 600. `archiveFile`
 * retries a 429. A call that still fails goes into `failed`, and the next run fetches it.
 */
export async function collectWeatherNormals(
  options: CollectOptions,
): Promise<CollectResult> {
  const { bronzeDir } = options;
  const held = new Set(
    (await readManifest(bronzeDir))
      .filter(
        (r) =>
          r.dataset === DATASET &&
          r.trading_dates.includes(WEATHER_POINTS_DATE),
      )
      .map((r) => r.source_url),
  );
  const result: CollectResult = { records: [], missing: [], failed: [] };
  for (const range of weatherNormalsRanges()) {
    const url = weatherUrl(range, options.baseUrl);
    if (held.has(url)) continue;
    try {
      result.records.push(
        await archiveFile({
          bronzeDir,
          dataset: DATASET,
          url,
          hubUrl: HUB_URL,
          tradingDates: [WEATHER_POINTS_DATE],
          fetch: options.fetch,
        }),
      );
    } catch (error) {
      result.failed.push({
        date: `${range.from}..${range.to}`,
        error: (error as Error).message,
      });
    }
  }
  return result;
}
