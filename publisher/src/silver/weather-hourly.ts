import { basename, dirname, join } from "node:path";
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { periodsInTradingDate, periodToUtc } from "../trading-time.ts";
import { WEATHER_POINTS } from "../weather-points.ts";
import {
  findBronze,
  lit,
  type PublishResult,
  writeParquetAtomically,
} from "./common.ts";

export const DATASET = "weather_hourly";

const UNITS = {
  temperature_2m: "°C",
  wind_speed_100m: "km/h",
  precipitation: "mm",
  shortwave_radiation: "W/m²",
};
const VARIABLES = Object.keys(UNITS);

/**
 * Read Open-Meteo responses into the temp table `source`: one row for each point and source
 * hour, with the columns `idx`, `latitude`, `longitude`, `elevation`, `event_end_utc`, `t` and
 * the four variables. It checks each file: a JSON array of nine objects, indexes 0 to 8 once
 * each, GMT with a zero offset, the units, a cell, and hourly arrays of one length. It then
 * checks all rows together: every time parses and does not repeat for a point, and every
 * value is finite (a null is allowed). It returns the problems found. `source` exists only
 * when there are none. The connection must have `TimeZone` set to UTC. The hourly and the
 * normals publishers share it, so both apply the same checks. With more than one file, each
 * problem of a file starts with the name of its bronze folder and file (`<sha256>/archive`).
 */
export async function loadWeatherResponses(
  connection: DuckDBConnection,
  paths: string[],
): Promise<string[]> {
  // Explicit columns: a missing key is NULL and a value of the wrong type fails here.
  try {
    await connection.run(
      `CREATE TEMP TABLE raw AS
       SELECT coalesce(location_id, 0) AS idx, * EXCLUDE (location_id)
       FROM read_json([${paths.map(lit).join(", ")}], filename = true, format = 'array', records = true, columns = {
         latitude: 'DOUBLE', longitude: 'DOUBLE', elevation: 'DOUBLE',
         utc_offset_seconds: 'BIGINT', timezone: 'VARCHAR', location_id: 'BIGINT',
         hourly_units: 'STRUCT(time VARCHAR, ${VARIABLES.map((v) => `${v} VARCHAR`).join(", ")})',
         hourly: 'STRUCT(time VARCHAR[], ${VARIABLES.map((v) => `${v} DOUBLE[]`).join(", ")})'
       })`,
    );
  } catch (error) {
    return [`cannot read the file: ${(error as Error).message}`];
  }

  const lengths = VARIABLES.map(
    (v) => `len(hourly.${v}) IS DISTINCT FROM len(hourly.time)`,
  ).join(" OR ");
  const units = VARIABLES.map(
    (v) =>
      `hourly_units.${v} IS DISTINCT FROM ${lit(UNITS[v as keyof typeof UNITS])}`,
  ).join(" OR ");
  const checked = (
    await connection.runAndReadAll(
      `SELECT filename,
         count(*) AS objects,
         count(DISTINCT idx) AS indexes,
         count(*) FILTER (WHERE idx NOT BETWEEN 0 AND ${WEATHER_POINTS.length - 1}) AS bad_indexes,
         count(*) FILTER (WHERE utc_offset_seconds IS DISTINCT FROM 0
           OR timezone IS DISTINCT FROM 'GMT') AS bad_zone,
         count(*) FILTER (WHERE ${units}) AS bad_units,
         count(*) FILTER (WHERE latitude IS NULL OR longitude IS NULL
           OR elevation IS NULL) AS no_cell,
         count(*) FILTER (WHERE hourly.time IS NULL OR ${lengths}) AS bad_lengths
       FROM raw GROUP BY filename`,
    )
  ).getRowObjectsJson() as Array<Record<string, unknown>>;
  const errors: string[] = [];
  for (const path of paths) {
    // A file with no objects has no group.
    const file = checked.find((row) => row.filename === path);
    const f = (key: string) => Number(file?.[key] ?? 0);
    const found: string[] = [];
    if (
      f("objects") !== WEATHER_POINTS.length ||
      f("indexes") !== WEATHER_POINTS.length ||
      f("bad_indexes") > 0
    )
      found.push(
        `expected ${WEATHER_POINTS.length} objects with location indexes 0 to ${WEATHER_POINTS.length - 1} once each, got ${f("objects")} objects and ${f("indexes")} distinct indexes`,
      );
    if (f("bad_zone") > 0)
      found.push(
        `${f("bad_zone")} objects are not in GMT with a zero UTC offset`,
      );
    if (f("bad_units") > 0)
      found.push(`${f("bad_units")} objects have an unexpected unit`);
    if (f("no_cell") > 0)
      found.push(
        `${f("no_cell")} objects have no latitude, longitude or elevation`,
      );
    if (f("bad_lengths") > 0)
      found.push(
        `${f("bad_lengths")} objects have hourly arrays of different lengths`,
      );
    errors.push(
      ...found.map((m) =>
        paths.length > 1
          ? `${basename(dirname(path))}/${basename(path)}: ${m}`
          : m,
      ),
    );
  }
  if (errors.length > 0) return errors;

  // One row for each point and source hour. The arrays are the same length, so they zip.
  await connection.run(
    `CREATE TEMP TABLE source AS
     SELECT idx, latitude, longitude, elevation,
       TRY_CAST(t || ':00+00' AS TIMESTAMPTZ) AS event_end_utc, t,
       temperature_2m, wind_speed_100m, precipitation, shortwave_radiation
     FROM (
       SELECT idx, latitude, longitude, elevation,
         unnest(hourly.time) AS t,
         ${VARIABLES.map((v) => `unnest(hourly.${v}) AS ${v}`).join(", ")}
       FROM raw
     )`,
  );
  const [times] = (
    await connection.runAndReadAll(
      `SELECT count(*) FILTER (WHERE event_end_utc IS NULL) AS bad_times,
         count(*) - count(DISTINCT (idx, event_end_utc)) AS repeats,
         count(*) FILTER (WHERE isnan(temperature_2m) OR isinf(temperature_2m)
           OR isnan(wind_speed_100m) OR isinf(wind_speed_100m)
           OR isnan(precipitation) OR isinf(precipitation)
           OR isnan(shortwave_radiation) OR isinf(shortwave_radiation)) AS bad_values
       FROM source`,
    )
  ).getRowObjectsJson() as Array<Record<string, unknown>>;
  const tm = (key: string) => Number(times?.[key]);
  if (tm("bad_times") > 0) errors.push(`${tm("bad_times")} times do not parse`);
  if (tm("repeats") > 0)
    errors.push(`${tm("repeats")} repeated times for a point`);
  if (tm("bad_values") > 0)
    errors.push(`${tm("bad_values")} values are not finite numbers`);
  return errors;
}

/**
 * Publish silver Parquet for one NZ trading date:
 * `<silverDir>/weather_hourly/trading_date=<date>/data.parquet` (ADR-0033).
 *
 * The bronze file is one Open-Meteo response: a JSON array of nine objects, one for each point,
 * in GMT. The first object has no `location_id`. Each later one has its index (1 to 8), which
 * silver maps to a point ID. Silver has one row for each point and UTC hour of the NZ date: 23,
 * 24 or 25 hours. The source time is the end of the hour, so `event_start_utc` is one hour
 * earlier (ADR-0003). `trading_date` is the NZ date of `event_start_utc`. The cell, and the
 * elevation of the requested point, are the values the source returned.
 *
 * There is no `processed_at` column (ADR-0003, ADR-0005).
 *
 * Missing (nothing written): no bronze file that lists the date; or every value of the date is
 * null at every point (ERA5 is about 6 days behind).
 * Invalid (nothing written): the file is not a JSON array of nine objects; the indexes are not
 * 0 to 8 once each; `utc_offset_seconds` is not 0 or `timezone` is not `GMT`; a unit other than
 * `°C`, `km/h`, `mm`, `W/m²`; a latitude, longitude or elevation that is null; hourly arrays of
 * different lengths; a time that does not parse or repeats; a value that is not a finite number
 * (`NaN` or infinity; a null is allowed); an hour of the date that is absent.
 * Partial (written): some hours have a null at some point. The nulls are kept. The result lists
 * the two trading periods inside each such hour.
 */
export async function publishWeatherHourly(options: {
  bronzeDir: string;
  silverDir: string;
  date: string;
}): Promise<PublishResult> {
  const { silverDir, date } = options;
  const bronze = await findBronze(options.bronzeDir, DATASET, date);
  if (!bronze) return { date, status: "missing" };

  // Hour k (1-based) holds trading periods 2k-1 and 2k. NZ midnight is on a UTC hour.
  const hours = Array.from(
    { length: periodsInTradingDate(date) / 2 },
    (_, i) => {
      const start = periodToUtc(date, 2 * i + 1).eventStartUtc;
      return {
        hour: i + 1,
        start: start.toString(),
        end: start.add({ hours: 1 }).toString(),
      };
    },
  );
  const expectedHours = `(VALUES ${hours.map((h) => `(${h.hour}, ${lit(h.start)}::TIMESTAMPTZ, ${lit(h.end)}::TIMESTAMPTZ)`).join(", ")}) e(hour, event_start_utc, event_end_utc)`;

  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run("SET TimeZone = 'UTC'");

    const problems = await loadWeatherResponses(connection, [bronze.path]);
    if (problems.length > 0)
      return { date, status: "invalid", errors: problems };

    // The hours of the date, for every point. A null value is allowed. An absent hour is not.
    await connection.run(
      `CREATE TEMP TABLE hourly AS
       SELECT s.*, e.hour, e.event_start_utc
       FROM source s JOIN ${expectedHours} ON s.event_end_utc = e.event_end_utc`,
    );
    const [cover] = (
      await connection.runAndReadAll(
        `SELECT count(*) AS rows,
           count(*) FILTER (WHERE temperature_2m IS NOT NULL
             OR wind_speed_100m IS NOT NULL OR precipitation IS NOT NULL
             OR shortwave_radiation IS NOT NULL) AS with_values,
           list(DISTINCT hour ORDER BY hour) FILTER (WHERE temperature_2m IS NULL
             OR wind_speed_100m IS NULL OR precipitation IS NULL
             OR shortwave_radiation IS NULL) AS null_hours
         FROM hourly`,
      )
    ).getRowObjectsJson() as Array<Record<string, unknown>>;
    const rows = Number(cover?.rows);
    const wanted = WEATHER_POINTS.length * hours.length;
    if (rows !== wanted)
      return {
        date,
        status: "invalid",
        errors: [
          `the response holds ${rows} of the ${wanted} point-hours of ${date}`,
        ],
      };
    // Every value of the date is null at every point: the source has no data for it yet.
    if (Number(cover?.with_values) === 0) return { date, status: "missing" };

    const pointIds = WEATHER_POINTS.map((p, i) => `(${i}, ${lit(p.id)})`).join(
      ", ",
    );
    const path = join(
      silverDir,
      DATASET,
      `trading_date=${date}`,
      "data.parquet",
    );
    await writeParquetAtomically(
      connection,
      `SELECT DATE ${lit(date)} AS trading_date, p.point_id,
         h.event_start_utc, h.event_end_utc,
         h.latitude AS cell_latitude, h.longitude AS cell_longitude,
         h.elevation AS elevation_metres,
         h.temperature_2m AS temperature_2m_celsius,
         h.wind_speed_100m AS wind_speed_100m_kilometres_per_hour,
         h.precipitation AS precipitation_millimetres,
         h.shortwave_radiation AS shortwave_radiation_watts_per_square_metre,
         ${lit(bronze.fileName)} AS bronze_file_name,
         ${lit(bronze.sha256)} AS bronze_sha256,
         ${bronze.retrievedAt ? `${lit(bronze.retrievedAt)}::TIMESTAMPTZ` : "NULL::TIMESTAMPTZ"} AS retrieved_at
       FROM hourly h JOIN (VALUES ${pointIds}) p(idx, point_id) USING (idx)
       ORDER BY p.point_id, h.event_start_utc`,
      path,
    );
    const nullHours = ((cover?.null_hours ?? []) as unknown[]).map(Number);
    const missingPeriods = nullHours.flatMap((hour) => [
      2 * hour - 1,
      2 * hour,
    ]);
    return missingPeriods.length === 0
      ? { date, status: "complete", rows, path }
      : { date, status: "partial", rows, path, missingPeriods };
  } finally {
    connection.closeSync();
  }
}
