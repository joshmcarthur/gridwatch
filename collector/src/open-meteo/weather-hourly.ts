import { WEATHER_POINTS } from "../../../publisher/src/weather-points.ts";
import { archiveFile, type ManifestRecord } from "../archive.ts";
import { eachDate } from "../date-range.ts";

export const DATASET = "weather_hourly";
/** The daily run re-reads this many days, to pick up late ERA5T values (ADR-0033). */
export const WEATHER_TRAILING_DAYS = 14;
/**
 * One call covers at most this many NZ dates. A one-year call for nine points can pass the
 * 120 second limit of `archiveFile` and makes one 3 MB file.
 */
const CHUNK_DAYS = 31;
const BASE_URL = "https://archive-api.open-meteo.com";
const HUB_URL = "https://open-meteo.com/en/docs/historical-weather-api";
const HOURLY =
  "temperature_2m,wind_speed_100m,precipitation,shortwave_radiation";

export interface CollectOptions {
  bronzeDir: string;
  /** First NZ trading date, `YYYY-MM-DD`. */
  from: string;
  /** Last NZ trading date, `YYYY-MM-DD`. */
  to: string;
  /** Override for tests. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

export interface CollectResult {
  records: ManifestRecord[];
  /** Always empty: the source has no list of dates. */
  missing: string[];
  /** One entry for each chunk that failed, labelled `from..to`. The run continues. */
  failed: Array<{ date: string; error: string }>;
}

/**
 * The request for the NZ dates `from` to `to`. NZ date D starts at UTC D-1 11:00 or 12:00 and
 * ends at UTC D 11:00 or 12:00, so the UTC dates are `from - 1` to `to`. The model is pinned
 * and the time zone is GMT, never `Pacific/Auckland` or `best_match` (ADR-0033).
 */
export function weatherUrl(
  range: { from: string; to: string },
  baseUrl = BASE_URL,
): string {
  const start = Temporal.PlainDate.from(range.from)
    .subtract({ days: 1 })
    .toString();
  const query = [
    `latitude=${WEATHER_POINTS.map((p) => p.latitude).join(",")}`,
    `longitude=${WEATHER_POINTS.map((p) => p.longitude).join(",")}`,
    `start_date=${start}`,
    `end_date=${range.to}`,
    `hourly=${HOURLY}`,
    "models=era5",
    "timezone=GMT",
  ].join("&");
  return `${baseUrl}/v1/archive?${query}`;
}

/**
 * Archive the hourly weather of the nine points for the NZ dates `from` to `to` into bronze,
 * in calls of at most 31 dates. The manifest `trading_dates` lists the NZ dates of each call.
 * A failed call goes into `failed` and the next call still runs.
 *
 * The URL holds the dates, so a daily run is status `new`. A same-day re-run is `changed`, never
 * `unchanged`, because each response holds a new `generationtime_ms`. Open-Meteo sends no
 * `Content-Length`, `ETag` or `Last-Modified` (measured), so `archiveFile` cannot check for
 * truncation and downloads every body.
 */
export async function collectWeatherHourly(
  options: CollectOptions,
): Promise<CollectResult> {
  const { bronzeDir, from, to } = options;
  const dates = eachDate(from, to);
  const result: CollectResult = { records: [], missing: [], failed: [] };
  for (let i = 0; i < dates.length; i += CHUNK_DAYS) {
    const chunk = dates.slice(i, i + CHUNK_DAYS);
    const range = { from: chunk[0] as string, to: chunk.at(-1) as string };
    try {
      result.records.push(
        await archiveFile({
          bronzeDir,
          dataset: DATASET,
          url: weatherUrl(range, options.baseUrl),
          hubUrl: HUB_URL,
          tradingDates: chunk,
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
