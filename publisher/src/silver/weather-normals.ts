import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { eachDate } from "../date-range.ts";
import { periodsInTradingDate, periodToUtc } from "../trading-time.ts";
import { WEATHER_NORMALS_PERIOD, WEATHER_POINTS } from "../weather-points.ts";
import {
  findBronze,
  findBronzeFiles,
  lit,
  type PublishResult,
  writeParquetAtomically,
} from "./common.ts";
import { loadWeatherResponses } from "./weather-hourly.ts";

export const DATASET = "weather_normals";

/**
 * Publish silver Parquet for one snapshot of the weather normals:
 * `<silverDir>/weather_normals/snapshot_date=<date>/data.parquet`.
 *
 * The bronze files of the snapshot are 30 Open-Meteo responses of nine points, one UTC year
 * each. Each hour goes to the NZ date of its start (source time minus one hour, ADR-0033),
 * with the day bounds of `trading-time.ts`. For each point and NZ day the mean temperature,
 * mean 100 m wind, rain sum and irradiance sum (Wh/m²) are built. The silver row is one for
 * each point and NZ calendar month (108 rows): the mean of those day values over the days of
 * the month in the period, and the mean of the 7-day rain sums that end on those days (only
 * full windows inside the period). Every day has the same weight. `sample_days` and
 * `sample_weeks` count the days and windows. The cell and elevation are the values returned.
 * Silver holds a reduction here, the exception in ADR-0005: about 2.4 million hourly rows have
 * no other reader, and bronze keeps the raw responses for any later rule.
 *
 * The provenance columns hold the newest bronze file of the snapshot. There is no
 * `processed_at` column. `period` is for tests: it defaults to 1991 to 2020.
 *
 * Missing (nothing written): no bronze file lists the snapshot date.
 * Invalid (nothing written): a check of the hourly response step fails for any file (a repeated
 * hour for a point is one of them); a point has a NZ day of the period without all its hours
 * (for example a chunk was not fetched); a value in the period is null; a point has more than
 * one cell or elevation across the files. There is no partial status: a normal built from part
 * of the 30 years is not a normal.
 */
export async function publishWeatherNormals(options: {
  bronzeDir: string;
  silverDir: string;
  date: string;
  period?: { from: string; to: string };
}): Promise<PublishResult> {
  const { silverDir, date } = options;
  const period = options.period ?? WEATHER_NORMALS_PERIOD;
  const bronze = await findBronze(options.bronzeDir, DATASET, date);
  if (!bronze) return { date, status: "missing" };
  const files = await findBronzeFiles(options.bronzeDir, DATASET, date);

  // The UTC bounds of each NZ day of the period. A day has 23, 24 or 25 hours.
  const dayRows = eachDate(period.from, period.to).map((day) => {
    const hours = periodsInTradingDate(day) / 2;
    const start = periodToUtc(day, 1).eventStartUtc;
    return `(${lit(day)}, ${lit(start.toString())}, ${lit(start.add({ hours }).toString())}, ${hours})`;
  });

  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run("SET TimeZone = 'UTC'");
    // One thread, so the sums add in one order and the same input gives the same bytes.
    await connection.run("SET threads = 1");

    const problems = await loadWeatherResponses(
      connection,
      files.map((f) => f.path),
    );
    if (problems.length > 0)
      return { date, status: "invalid", errors: problems };

    const cells = (
      await connection.runAndReadAll(
        `SELECT idx FROM source GROUP BY idx
         HAVING count(DISTINCT (latitude, longitude, elevation)) > 1 ORDER BY idx`,
      )
    ).getRowObjectsJson() as Array<{ idx: number }>;
    if (cells.length > 0)
      return {
        date,
        status: "invalid",
        errors: cells.map(
          (c) =>
            `${WEATHER_POINTS[Number(c.idx)]?.id} has more than one cell or elevation across the files`,
        ),
      };

    await connection.run(
      `CREATE TEMP TABLE days AS
       SELECT d::DATE AS day, s::TIMESTAMPTZ AS start_utc, e::TIMESTAMPTZ AS end_utc, h AS hours
       FROM (VALUES ${dayRows.join(", ")}) v(d, s, e, h)`,
    );
    // The hour belongs to the NZ day that holds its start. No DuckDB time zone is used.
    await connection.run(
      `CREATE TEMP TABLE hourly AS
       SELECT s.idx, d.day, d.hours, s.temperature_2m, s.wind_speed_100m,
         s.precipitation, s.shortwave_radiation
       FROM (SELECT *, event_end_utc - INTERVAL 1 HOUR AS event_start_utc FROM source) s
       ASOF JOIN days d ON s.event_start_utc >= d.start_utc
       WHERE s.event_start_utc < d.end_utc`,
    );
    const [check] = (
      await connection.runAndReadAll(
        `SELECT
           (SELECT count(*) FROM (
              SELECT idx, day FROM hourly GROUP BY idx, day
              HAVING count(*) = any_value(hours))) AS full_days,
           (SELECT count(*) FROM hourly WHERE temperature_2m IS NULL
              OR wind_speed_100m IS NULL OR precipitation IS NULL
              OR shortwave_radiation IS NULL) AS nulls,
           (SELECT count(*) FROM days) AS days`,
      )
    ).getRowObjectsJson() as Array<Record<string, unknown>>;
    const errors: string[] = [];
    const wantedDays = WEATHER_POINTS.length * Number(check?.days);
    if (Number(check?.full_days) !== wantedDays)
      errors.push(
        `${wantedDays - Number(check?.full_days)} of the ${wantedDays} point-days of ${period.from} to ${period.to} lack hours`,
      );
    if (Number(check?.nulls) > 0)
      errors.push(`${check?.nulls} hours in the period have a null value`);
    if (errors.length > 0) return { date, status: "invalid", errors };

    const pointIds = WEATHER_POINTS.map((p, i) => `(${i}, ${lit(p.id)})`).join(
      ", ",
    );
    const path = join(
      silverDir,
      DATASET,
      `snapshot_date=${date}`,
      "data.parquet",
    );
    await writeParquetAtomically(
      connection,
      `WITH daily AS (
         SELECT idx, day,
           avg(temperature_2m) AS temperature, avg(wind_speed_100m) AS wind,
           sum(precipitation) AS rain, sum(shortwave_radiation) AS radiation
         FROM hourly GROUP BY idx, day
       ), weekly AS (
         SELECT *, CASE WHEN count(*) OVER w = 7 THEN sum(rain) OVER w END AS rain_week
         FROM daily
         WINDOW w AS (PARTITION BY idx ORDER BY day ROWS 6 PRECEDING)
       ), months AS (
         SELECT idx, date_part('month', day)::INTEGER AS month,
           count(*) AS sample_days, count(rain_week) AS sample_weeks,
           avg(temperature) AS temperature, avg(wind) AS wind,
           avg(rain) AS rain, avg(rain_week) AS rain_week, avg(radiation) AS radiation
         FROM weekly GROUP BY idx, month
       ), cells AS (
         SELECT idx, any_value(latitude) AS latitude, any_value(longitude) AS longitude,
           any_value(elevation) AS elevation
         FROM source GROUP BY idx
       )
       SELECT DATE ${lit(date)} AS snapshot_date, p.point_id, m.month,
         m.sample_days, m.sample_weeks,
         c.latitude AS cell_latitude, c.longitude AS cell_longitude,
         c.elevation AS elevation_metres,
         m.temperature AS temperature_2m_celsius,
         m.wind AS wind_speed_100m_kilometres_per_hour,
         m.rain AS precipitation_day_millimetres,
         m.rain_week AS precipitation_week_millimetres,
         m.radiation AS shortwave_radiation_day_watt_hours_per_square_metre,
         ${lit(bronze.fileName)} AS bronze_file_name,
         ${lit(bronze.sha256)} AS bronze_sha256,
         ${bronze.retrievedAt ? `${lit(bronze.retrievedAt)}::TIMESTAMPTZ` : "NULL::TIMESTAMPTZ"} AS retrieved_at
       FROM months m
       JOIN (VALUES ${pointIds}) p(idx, point_id) USING (idx)
       JOIN cells c USING (idx)
       ORDER BY p.point_id, m.month`,
      path,
    );
    const [count] = (
      await connection.runAndReadAll(
        `SELECT count(*) AS rows FROM read_parquet(${lit(path)})`,
      )
    ).getRowObjectsJson() as Array<{ rows: string }>;
    return { date, status: "complete", rows: Number(count?.rows), path };
  } finally {
    connection.closeSync();
  }
}
