import { existsSync } from "node:fs";
import { join } from "node:path";
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { lit, type PublishResult } from "../silver/common.ts";
import { periodsInTradingDate } from "../trading-time.ts";
import { WEATHER_POINTS } from "../weather-points.ts";
import {
  type GoldInput,
  type GoldPublishOptions,
  goldDataset,
  goldPartitionPath,
  goldStamp,
  inputFingerprint,
  inputStatusesComplete,
  listSql,
  silverPartitionPath,
  snapshotDate,
  windowDates,
  writeGoldTables,
} from "./common.ts";

/**
 * Gold weather by point and NZ trading day, with the difference from the normal.
 * Bump `ANALYSIS_VERSION` by hand with any change to the logic (ADR-0011).
 *
 * - The NZ day comes from silver: the `weather_hourly` partition of D holds the 23, 24 or 25
 *   hours whose start falls in D (ADR-0033). Gold does not assign hours again. It never reads
 *   the Open-Meteo `daily` values, which are for UTC days (0.8 °C off for Wellington on
 *   26 Jul 2026).
 * - Day values: mean temperature, mean 100 m wind, rain sum (mm) and irradiance sum (Wh/m²).
 *   The silver normals use the same day rule. A test checks that the two agree.
 * - A value with a missing hour is null, because a partial sum or mean is false. The row is
 *   still written (ADR-0011: flag, do not drop).
 * - Difference: `value - normal` in °C for temperature, `100 * (value - normal) / normal` in
 *   percent for the others. Null when the value or the normal is null, or when the normal is
 *   not above 0 (a guard: no normal is 0 today). Full precision: rounding is for the sentences.
 * - `inputs_complete` is true only when the `_completeness` status of `weather_hourly` for D is
 *   `complete`, every hour has all four values, the normals snapshot has a row for the point
 *   and month, and that row has the same cell and elevation as the hourly rows. So a point
 *   change without a new normals snapshot gives false, not a false comparison.
 * - Weather lag: ERA5 is about 6 days behind. A date with no silver partition has no gold row.
 *   At the edge of the lag silver is `partial`, so gold writes null values with
 *   `inputs_complete = false`. A later collect changes the silver `bronze_sha256`, and the
 *   runner builds the date again. Gold never fills or interpolates a value.
 * - Each row carries the tie of its point, so the sentences can join temperature to grid load
 *   by island, wind to generation by point of connection, and rain to the HMD site.
 */
export const ANALYSIS_VERSION = 1;

export const DAY_TABLES = ["weather_by_point_day"] as const;
export const WEEK_TABLES = ["rain_by_point_week"] as const;

const HOURLY: GoldInput = {
  layer: "silver",
  table: "weather_hourly",
  versionColumn: "bronze_sha256",
  completenessDataset: "weather_hourly",
};

const NORMALS: GoldInput = {
  layer: "silver",
  table: "weather_normals",
  versionColumn: "bronze_sha256",
  completenessDataset: null,
  partitionKey: "snapshot_date",
};

const DAY_INPUTS: GoldInput[] = [HOURLY, NORMALS];

/** The week of D is the 7 NZ days D-6 to D. */
const WEEK_WINDOW_DAYS = 6;
const WEEK_DAYS = WEEK_WINDOW_DAYS + 1;

const WEEK_INPUTS: GoldInput[] = [
  {
    layer: "gold",
    table: DAY_TABLES[0],
    versionColumn: "inputs_sha256",
    completenessDataset: null,
    windowDays: WEEK_WINDOW_DAYS,
  },
  NORMALS,
];

/**
 * One day value of the point. `hourly` is the silver column. `normal` is the column of the
 * normals row. The value is the aggregate of the day only when every hour has it (a partial mean
 * or sum is false). The temperature difference is in degrees, the others in percent.
 */
interface Measure {
  hourly: string;
  aggregate: "avg" | "sum";
  value: string;
  normal: string;
  difference: string;
  percent: boolean;
}

const MEASURES: readonly Measure[] = [
  {
    hourly: "temperature_2m_celsius",
    aggregate: "avg",
    value: "temperature_2m_celsius",
    normal: "temperature_2m_normal_celsius",
    difference: "temperature_2m_difference_celsius",
    percent: false,
  },
  {
    hourly: "wind_speed_100m_kilometres_per_hour",
    aggregate: "avg",
    value: "wind_speed_100m_kilometres_per_hour",
    normal: "wind_speed_100m_normal_kilometres_per_hour",
    difference: "wind_speed_100m_difference_percent",
    percent: true,
  },
  {
    hourly: "precipitation_millimetres",
    aggregate: "sum",
    value: "precipitation_day_millimetres",
    normal: "precipitation_day_normal_millimetres",
    difference: "precipitation_day_difference_percent",
    percent: true,
  },
  {
    // Hourly mean W/m² times one hour is Wh/m², so the day sum is in Wh/m².
    hourly: "shortwave_radiation_watts_per_square_metre",
    aggregate: "sum",
    value: "shortwave_radiation_day_watt_hours_per_square_metre",
    normal: "shortwave_radiation_day_normal_watt_hours_per_square_metre",
    difference: "shortwave_radiation_day_difference_percent",
    percent: true,
  },
];

const CELL_COLUMNS = ["cell_latitude", "cell_longitude", "elevation_metres"];

/** `NULL::VARCHAR` or a string literal. */
const optionalLit = (value: string | null) =>
  value === null ? "NULL::VARCHAR" : lit(value);

/** The tie of each point as a VALUES list. */
const pointsSql = (points: typeof WEATHER_POINTS) =>
  `(VALUES ${points
    .map(
      (p) =>
        `(${lit(p.id)}, ${lit(p.question)}, ${optionalLit("island" in p.tie ? p.tie.island : null)}, ${listSql("pointsOfConnection" in p.tie ? p.tie.pointsOfConnection : [])}, ${optionalLit("hmdSite" in p.tie ? p.tie.hmdSite : null)})`,
    )
    .join(
      ", ",
    )}) p(point_id, question, island, points_of_connection, hmd_site)`;

/**
 * The silver normals partition that a date reads: the snapshot that `snapshotDate` picks. Its
 * snapshot date and file, or undefined when there is no snapshot.
 */
const normalsFor = (silverDir: string, date: string) => {
  const snapshot = snapshotDate(silverDir, NORMALS.table, date);
  return snapshot === undefined
    ? undefined
    : {
        snapshotDate: snapshot,
        path: join(
          silverDir,
          NORMALS.table,
          `snapshot_date=${snapshot}`,
          "data.parquet",
        ),
      };
};

/** `100 * (value - normal) / normal`, null when the normal is not greater than 0. */
const percentSql = (value: string, normal: string) =>
  `CASE WHEN ${normal} > 0 THEN 100 * (${value} - ${normal}) / ${normal} END`;

/** What `publish` returns for a written partition: complete when every row is complete. */
async function resultOf(
  connection: DuckDBConnection,
  goldDir: string,
  table: string,
  date: string,
): Promise<PublishResult> {
  const path = goldPartitionPath(goldDir, table, date);
  const [count] = (
    await connection.runAndReadAll(
      `SELECT count(*) AS n, count(*) FILTER (WHERE inputs_complete) AS ok
       FROM read_parquet(${lit(path)})`,
    )
  ).getRowObjectsJson() as Array<{ n: string; ok: string }>;
  const rows = Number(count?.n);
  return Number(count?.ok) === rows
    ? { date, status: "complete", rows, path }
    : { date, status: "partial", rows, path, missingPeriods: [] };
}

/**
 * Publish `weather_by_point_day` for one NZ trading date. One row for each of the nine
 * points, from silver `weather_hourly` for the date and the silver `weather_normals` snapshot
 * that the date reads. Missing: no hourly partition, or no normals snapshot. Partial: a row has
 * `inputs_complete = false`.
 */
export async function publishWeather(
  options: GoldPublishOptions,
): Promise<PublishResult> {
  const { silverDir, goldDir, completeness, date } = options;
  const hourlyPath = silverPartitionPath(silverDir, HOURLY.table, date);
  const normals = normalsFor(silverDir, date);
  if (!existsSync(hourlyPath) || !normals) return { date, status: "missing" };

  const hours = periodsInTradingDate(date) / 2;
  const month = Number(date.slice(5, 7));
  const inputsSha256 = await inputFingerprint(
    silverDir,
    goldDir,
    ANALYSIS_VERSION,
    DAY_INPUTS,
    completeness,
    date,
  );
  const statusOk = inputStatusesComplete(completeness, [HOURLY], date);

  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run("SET TimeZone = 'UTC'");
    await connection.run("SET threads = 1");
    // The cell comparison is also the normals-row check: no row for the point gives null cells.
    const select = `WITH h AS (
         SELECT point_id,
           ${CELL_COLUMNS.map((c) => `any_value(${c}) AS ${c}`).join(", ")},
           ${MEASURES.map((m) => `CASE WHEN count(${m.hourly}) = ${hours} THEN ${m.aggregate}(${m.hourly}) END AS ${m.value}`).join(", ")}
         FROM read_parquet(${lit(hourlyPath)}) GROUP BY point_id
       ), n AS (
         SELECT point_id, ${CELL_COLUMNS.map((c) => `${c} AS n_${c}`).join(", ")},
           ${MEASURES.map((m) => `${m.value} AS ${m.normal}`).join(", ")}
         FROM read_parquet(${lit(normals.path)}) WHERE month = ${month}
       )
       SELECT DATE ${lit(date)} AS trading_date, p.point_id, p.question, p.island,
         p.points_of_connection, p.hmd_site,
         ${hours}::INTEGER AS hours,
         DATE ${lit(normals.snapshotDate)} AS normals_snapshot_date,
         ${MEASURES.map(
           (m) =>
             `h.${m.value}, n.${m.normal}, ${m.percent ? percentSql(`h.${m.value}`, `n.${m.normal}`) : `h.${m.value} - n.${m.normal}`} AS ${m.difference}`,
         ).join(", ")},
         ${goldStamp(
           ANALYSIS_VERSION,
           inputsSha256,
           `coalesce(${statusOk}
             AND ${MEASURES.map((m) => `h.${m.value} IS NOT NULL`).join(" AND ")}
             AND ${CELL_COLUMNS.map((c) => `h.${c} = n.n_${c}`).join(" AND ")}, false)`,
         )}
       FROM ${pointsSql(WEATHER_POINTS)}
       LEFT JOIN h USING (point_id) LEFT JOIN n USING (point_id)
       ORDER BY p.point_id`;
    await writeGoldTables(connection, [[DAY_TABLES[0], select]], goldDir, date);
    return await resultOf(connection, goldDir, DAY_TABLES[0], date);
  } finally {
    connection.closeSync();
  }
}

export const weather = goldDataset({
  id: "gold_weather",
  tables: DAY_TABLES,
  inputs: DAY_INPUTS,
  analysisVersion: ANALYSIS_VERSION,
  publish: publishWeather,
});

/**
 * Publish `rain_by_point_week` for one NZ trading date. One row for each rain point.
 * The week sum is the sum of `precipitation_day_millimetres` of the 7 NZ days D-6 to D, only when
 * all 7 day rows exist and each has a rain value. The row is complete only when all 7 day rows
 * are complete and were built against the same normals snapshot as this row (a new snapshot is a
 * point change, so an older day could be a different cell). The normal is the week normal of the
 * month of D. Missing: no day partition for D, or no normals snapshot.
 */
export async function publishWeatherRainWeek(
  options: GoldPublishOptions,
): Promise<PublishResult> {
  const { silverDir, goldDir, completeness, date } = options;
  const normals = normalsFor(silverDir, date);
  if (!existsSync(goldPartitionPath(goldDir, DAY_TABLES[0], date)) || !normals)
    return { date, status: "missing" };

  const files = windowDates(date, WEEK_WINDOW_DAYS)
    .map((day) => goldPartitionPath(goldDir, DAY_TABLES[0], day))
    .filter((file) => existsSync(file));
  const month = Number(date.slice(5, 7));
  const inputsSha256 = await inputFingerprint(
    silverDir,
    goldDir,
    ANALYSIS_VERSION,
    WEEK_INPUTS,
    completeness,
    date,
  );

  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run("SET TimeZone = 'UTC'");
    await connection.run("SET threads = 1");
    const rain = "precipitation_day_millimetres";
    const select = `WITH w AS (
         SELECT point_id, count(*) AS days,
           CASE WHEN count(*) = ${WEEK_DAYS} AND count(${rain}) = ${WEEK_DAYS} THEN sum(${rain}) END AS week,
           count(*) FILTER (WHERE inputs_complete
             AND normals_snapshot_date = DATE ${lit(normals.snapshotDate)}) = ${WEEK_DAYS} AS days_complete
         FROM read_parquet([${files.map(lit).join(", ")}]) GROUP BY point_id
       ), n AS (
         SELECT point_id, precipitation_week_millimetres AS normal
         FROM read_parquet(${lit(normals.path)}) WHERE month = ${month}
       )
       SELECT DATE ${lit(date)} AS trading_date, p.point_id, p.hmd_site,
         coalesce(w.days, 0)::INTEGER AS days,
         DATE ${lit(normals.snapshotDate)} AS normals_snapshot_date,
         w.week AS precipitation_week_millimetres,
         n.normal AS precipitation_week_normal_millimetres,
         ${percentSql("w.week", "n.normal")} AS precipitation_week_difference_percent,
         ${goldStamp(ANALYSIS_VERSION, inputsSha256, "coalesce(w.days_complete, false)")}
       FROM ${pointsSql(WEATHER_POINTS.filter((p) => p.question === "rain"))}
       LEFT JOIN w USING (point_id) LEFT JOIN n USING (point_id)
       ORDER BY p.point_id`;
    await writeGoldTables(
      connection,
      [[WEEK_TABLES[0], select]],
      goldDir,
      date,
    );
    return await resultOf(connection, goldDir, WEEK_TABLES[0], date);
  } finally {
    connection.closeSync();
  }
}

export const weatherRainWeek = goldDataset({
  id: "gold_weather_rain_week",
  tables: WEEK_TABLES,
  inputs: WEEK_INPUTS,
  analysisVersion: ANALYSIS_VERSION,
  publish: publishWeatherRainWeek,
});
