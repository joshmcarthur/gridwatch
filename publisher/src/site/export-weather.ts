import { existsSync } from "node:fs";
import type { DuckDBConnection } from "@duckdb/node-api";
import { goldPartitionPath } from "../gold/common.ts";
import { TABLES as DEMAND_TABLES } from "../gold/demand-deviation.ts";
import { TABLES as GENERATION_TABLES } from "../gold/generation.ts";
import { FUEL_TABLES } from "../gold/generation-change.ts";
import { TABLES as GRID_LOAD_TABLES } from "../gold/grid-load.ts";
import { DAY_TABLES, WEEK_TABLES } from "../gold/weather.ts";
import { lit } from "../silver/common.ts";
import { periodsInTradingDate } from "../trading-time.ts";
import { WEATHER_POINTS } from "../weather-points.ts";
import type {
  Island,
  WeatherGridLoad,
  WeatherRainWeek,
  WeatherSection,
  WeatherTemperature,
  WeatherWind,
  WeatherWindGeneration,
} from "./contract.ts";
import { numberOrNull, readStamp, roundOrNull, rowsOf } from "./gold-read.ts";

const [WEATHER_DAY] = DAY_TABLES;
const [RAIN_WEEK] = WEEK_TABLES;
const GRID_LOAD_DAY = GRID_LOAD_TABLES[1];
const [DEMAND_BASELINES] = DEMAND_TABLES;
const [FUEL_BASELINES] = FUEL_TABLES;
const FUEL_DAY = GENERATION_TABLES[3];

/**
 * The six gold tables that the weather section reads (ADR-0014, #274). The day file hash holds
 * the version of each, so a late weather fill or a changed baseline rebuilds the day.
 */
export const WEATHER_TABLES = [
  WEATHER_DAY,
  RAIN_WEEK,
  GRID_LOAD_DAY,
  DEMAND_BASELINES,
  FUEL_DAY,
  FUEL_BASELINES,
] as const;

const ISLANDS: readonly Island[] = ["NI", "SI"];

/** `100 * (value - usual) / usual`, null when a number is missing or the usual is not above 0. */
const percentOf = (value: number | null, usual: number | null) =>
  value === null || usual === null || usual <= 0
    ? null
    : (100 * (value - usual)) / usual;

/**
 * The per-period median baselines of some subjects on a date, summed. A subject is usable only
 * when it has one row for each period of the date, and each row is ready, has a median, and is
 * complete. Otherwise its sum is null: a partial sum would understate the usual day. So a
 * DST-end day (50 periods, 48 medians) has no usual.
 */
async function baselineSums(
  connection: DuckDBConnection,
  goldDir: string,
  table: string,
  date: string,
  subjects: readonly string[],
): Promise<Map<string, number | null>> {
  const sums = new Map<string, number | null>();
  const path = goldPartitionPath(goldDir, table, date);
  if (!existsSync(path)) return sums;
  const reader = await connection.runAndReadAll(
    `SELECT subject_id, count(*) AS n,
       count(*) FILTER (WHERE baseline_ready AND baseline_median IS NOT NULL
         AND inputs_complete) AS ok,
       sum(baseline_median) AS total
     FROM read_parquet(${lit(path)})
     WHERE subject_id IN (${subjects.map(lit).join(", ")})
     GROUP BY subject_id`,
  );
  const periods = periodsInTradingDate(date);
  for (const row of reader.getRowObjectsJson() as Array<
    Record<string, unknown>
  >) {
    const usable = Number(row.n) === periods && Number(row.ok) === periods;
    sums.set(String(row.subject_id), usable ? numberOrNull(row.total) : null);
  }
  return sums;
}

/**
 * A row's flag is false when any number is null, so validation never fails a day. A gold row
 * that is complete with a null percent (a normal of 0) is flagged, not a failed day.
 */
const withFlag = <T extends { inputs_complete: boolean }>(
  row: T,
  numbers: ReadonlyArray<number | null>,
): T => ({
  ...row,
  inputs_complete: row.inputs_complete && numbers.every((n) => n !== null),
});

async function pointRows(
  connection: DuckDBConnection,
  goldDir: string,
  date: string,
) {
  const rows = await rowsOf(
    connection,
    goldDir,
    WEATHER_DAY,
    date,
    `point_id, island, inputs_complete,
     temperature_2m_celsius, temperature_2m_normal_celsius, temperature_2m_difference_celsius,
     wind_speed_100m_kilometres_per_hour, wind_speed_100m_normal_kilometres_per_hour,
     wind_speed_100m_difference_percent`,
    "point_id",
  );
  const byId = new Map(rows.map((row) => [String(row.point_id), row]));
  const ofQuestion = (question: string) =>
    WEATHER_POINTS.filter((point) => point.question === question).flatMap(
      (point) => {
        const row = byId.get(point.id);
        return row ? [{ point, row }] : [];
      },
    );
  const temperature: WeatherTemperature[] = ofQuestion("temperature").map(
    ({ point, row }) => {
      const numbers = [
        roundOrNull(numberOrNull(row.temperature_2m_celsius), 2),
        roundOrNull(numberOrNull(row.temperature_2m_normal_celsius), 2),
        roundOrNull(numberOrNull(row.temperature_2m_difference_celsius), 2),
      ] as const;
      return withFlag(
        {
          point_id: point.id,
          name: point.name,
          island: String(row.island) as Island,
          celsius: numbers[0],
          normal_celsius: numbers[1],
          difference_celsius: numbers[2],
          inputs_complete: row.inputs_complete === true,
        },
        numbers,
      );
    },
  );
  const wind: WeatherWind[] = ofQuestion("wind").map(({ point, row }) => {
    const numbers = [
      roundOrNull(numberOrNull(row.wind_speed_100m_kilometres_per_hour), 2),
      roundOrNull(
        numberOrNull(row.wind_speed_100m_normal_kilometres_per_hour),
        2,
      ),
      roundOrNull(numberOrNull(row.wind_speed_100m_difference_percent), 2),
    ] as const;
    return withFlag(
      {
        point_id: point.id,
        name: point.name,
        kilometres_per_hour: numbers[0],
        normal_kilometres_per_hour: numbers[1],
        difference_percent: numbers[2],
        inputs_complete: row.inputs_complete === true,
      },
      numbers,
    );
  });
  return { temperature, wind };
}

async function rainRows(
  connection: DuckDBConnection,
  goldDir: string,
  date: string,
): Promise<WeatherRainWeek[]> {
  if (!existsSync(goldPartitionPath(goldDir, RAIN_WEEK, date))) return [];
  const rows = await rowsOf(
    connection,
    goldDir,
    RAIN_WEEK,
    date,
    `point_id, days, inputs_complete, precipitation_week_millimetres,
     precipitation_week_normal_millimetres, precipitation_week_difference_percent`,
    "point_id",
  );
  const byId = new Map(rows.map((row) => [String(row.point_id), row]));
  return WEATHER_POINTS.filter((point) => point.question === "rain").flatMap(
    (point) => {
      const row = byId.get(point.id);
      if (!row) return [];
      const numbers = [
        roundOrNull(numberOrNull(row.precipitation_week_millimetres), 2),
        roundOrNull(numberOrNull(row.precipitation_week_normal_millimetres), 2),
        roundOrNull(numberOrNull(row.precipitation_week_difference_percent), 2),
      ] as const;
      return [
        withFlag(
          {
            point_id: point.id,
            name: point.name,
            days: Number(row.days),
            millimetres: numbers[0],
            normal_millimetres: numbers[1],
            difference_percent: numbers[2],
            inputs_complete: row.inputs_complete === true,
          },
          numbers,
        ),
      ];
    },
  );
}

async function gridLoadRows(
  connection: DuckDBConnection,
  goldDir: string,
  date: string,
): Promise<WeatherGridLoad[]> {
  if (!existsSync(goldPartitionPath(goldDir, GRID_LOAD_DAY, date))) return [];
  const rows = await rowsOf(
    connection,
    goldDir,
    GRID_LOAD_DAY,
    date,
    "island, load_mwh, inputs_complete",
    "island",
  );
  const usual = await baselineSums(
    connection,
    goldDir,
    DEMAND_BASELINES,
    date,
    ISLANDS,
  );
  return ISLANDS.flatMap((island) => {
    const row = rows.find((r) => r.island === island);
    if (!row) return [];
    const load = numberOrNull(row.load_mwh);
    const usualLoad = usual.get(island) ?? null;
    const numbers = [
      roundOrNull(load, 3),
      roundOrNull(usualLoad, 3),
      roundOrNull(percentOf(load, usualLoad), 2),
    ] as const;
    return [
      withFlag(
        {
          island,
          megawatt_hours: numbers[0],
          usual_megawatt_hours: numbers[1],
          difference_percent: numbers[2],
          inputs_complete: row.inputs_complete === true,
        },
        numbers,
      ),
    ];
  });
}

/** Wind of both islands. Null when gold has neither the day nor the baseline partition. */
async function windGeneration(
  connection: DuckDBConnection,
  goldDir: string,
  date: string,
): Promise<WeatherWindGeneration | null> {
  const dayPath = goldPartitionPath(goldDir, FUEL_DAY, date);
  const hasDay = existsSync(dayPath);
  const hasBaseline = existsSync(
    goldPartitionPath(goldDir, FUEL_BASELINES, date),
  );
  if (!hasDay && !hasBaseline) return null;
  let generated: number | null = null;
  let dayComplete = false;
  if (hasDay) {
    const reader = await connection.runAndReadAll(
      `SELECT count(*) AS n, sum(megawatt_hours) AS total,
         coalesce(bool_and(inputs_complete), false) AS ok
       FROM read_parquet(${lit(dayPath)})
       WHERE fuel_category = 'wind' AND island IS NOT NULL`,
    );
    const [row] = reader.getRowObjectsJson() as Array<Record<string, unknown>>;
    // Both islands, or the usual day would cover more than the day.
    if (row && Number(row.n) === ISLANDS.length) {
      generated = numberOrNull(row.total);
      dayComplete = row.ok === true;
    }
  }
  const sums = await baselineSums(
    connection,
    goldDir,
    FUEL_BASELINES,
    date,
    ISLANDS.map((island) => `wind|${island}`),
  );
  const parts = ISLANDS.map((island) => sums.get(`wind|${island}`) ?? null);
  // MW over a 30 minute period is MWh / 2.
  const usual = parts.every((part) => part !== null)
    ? (parts as number[]).reduce((a, b) => a + b, 0) / 2
    : null;
  const numbers = [
    roundOrNull(generated, 3),
    roundOrNull(usual, 3),
    roundOrNull(percentOf(generated, usual), 2),
  ] as const;
  return withFlag(
    {
      megawatt_hours: numbers[0],
      usual_megawatt_hours: numbers[1],
      difference_percent: numbers[2],
      inputs_complete: dayComplete,
    },
    numbers,
  );
}

/**
 * Weather against the normal, and island grid load and national wind output against the usual
 * (ADR-0014). Numbers only: the site writes the sentences. A date with no
 * `weather_by_point_day` partition is `missing` with empty arrays, never zeros. °C, km/h, mm
 * and percent keep 2 decimals, MWh 3. Solar is not exported.
 *
 * There are two kinds of usual. Gold holds both, so the export reads only the partitions of the
 * date:
 * - Grid load: the sum over the periods of the day of the `demand_deviation_baselines` median
 *   (the same period on the same weekday, the last 8 weeks).
 * - Wind output: the sum of the `fuel_generation_change_baselines` medians for `wind|NI` and
 *   `wind|SI` (the same period, the last 28 days), divided by 2, because the medians are MW
 *   over 30 minutes.
 */
export async function buildWeather(
  connection: DuckDBConnection,
  goldDir: string,
  date: string,
): Promise<WeatherSection> {
  const base = {
    silver_tables: [],
    gold_tables: [...WEATHER_TABLES],
    datasets: [],
    missing_periods: [],
  };
  const stamp = await readStamp(
    connection,
    goldPartitionPath(goldDir, WEATHER_DAY, date),
  );
  if (!stamp)
    return {
      ...base,
      state: "missing",
      analysis_version: null,
      inputs_sha256: null,
      temperature: [],
      wind: [],
      rain_week: [],
      grid_load: [],
      wind_generation: null,
    };
  const { temperature, wind } = await pointRows(connection, goldDir, date);
  return {
    ...base,
    state: stamp.inputs_complete ? "complete" : "incomplete",
    analysis_version: stamp.analysis_version,
    inputs_sha256: stamp.inputs_sha256,
    temperature,
    wind,
    rain_week: await rainRows(connection, goldDir, date),
    grid_load: await gridLoadRows(connection, goldDir, date),
    wind_generation: await windGeneration(connection, goldDir, date),
  };
}
