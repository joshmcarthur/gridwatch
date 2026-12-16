import { goldPartitionPath } from "../common.ts";
import { writeParquet } from "./parquet.ts";

export type Row = Record<string, string | number | boolean | null>;

/** The six gold tables that the site weather section reads, in the order of `WEATHER_TABLES`. */
const TABLES = [
  "weather_by_point_day",
  "rain_by_point_week",
  "grid_load_day",
  "demand_deviation_baselines",
  "generation_by_fuel_day",
  "fuel_generation_change_baselines",
] as const;

export interface WeatherGoldOptions {
  /** The `inputs_sha256` of every row. Default `sha-<date>`. */
  sha?: string;
  /** Write only these tables. Default all six. */
  tables?: readonly string[];
  /** Replace the baseline rows of a subject, for example `SI` or `wind|NI`. */
  baselines?: Record<string, BaselineRow[]>;
}

const stampTypes = {
  analysis_version: "INTEGER",
  inputs_sha256: "VARCHAR",
  inputs_complete: "BOOLEAN",
};

/** One baseline row for each period of `periods`, every row ready with a median. */
export type BaselineRow = {
  subject_id: string;
  trading_period: number;
  baseline_ready: boolean;
  baseline_median: number | null;
  inputs_complete: boolean;
};

export const baselineRows = (
  subject: string,
  periods: number,
  median: number,
): BaselineRow[] =>
  Array.from({ length: periods }, (_, i) => ({
    subject_id: subject,
    trading_period: i + 1,
    baseline_ready: true,
    baseline_median: median,
    inputs_complete: true,
  }));

/**
 * Gold for the site weather section on a Sunday of July: the nine weather points, the two rain
 * points, grid load and the baselines of both islands, and wind generation with its baselines.
 * Sums that a test can check by hand: SI baseline 800 MWh a period, NI 1,400; wind baseline
 * 150 MW (NI) and 100 MW (SI) a period.
 */
export async function writeWeatherGold(
  goldDir: string,
  date: string,
  options: WeatherGoldOptions = {},
) {
  const periods = 48;
  const stamp = {
    analysis_version: 1,
    inputs_sha256: options.sha ?? `sha-${date}`,
    inputs_complete: true,
  };
  const write = async (
    table: (typeof TABLES)[number],
    types: Record<string, string>,
    rows: Row[],
  ) => {
    if (options.tables && !options.tables.includes(table)) return;
    await writeParquet(
      goldPartitionPath(goldDir, table, date),
      { ...types, ...stampTypes },
      rows.map((row) => ({ ...stamp, ...row })),
    );
  };
  const point = (
    point_id: string,
    question: string,
    values: Partial<Row> = {},
  ): Row => ({
    point_id,
    question,
    island: null,
    temperature_2m_celsius: null,
    temperature_2m_normal_celsius: null,
    temperature_2m_difference_celsius: null,
    wind_speed_100m_kilometres_per_hour: null,
    wind_speed_100m_normal_kilometres_per_hour: null,
    wind_speed_100m_difference_percent: null,
    ...values,
  });
  const temperature = (
    id: string,
    island: string,
    [c, n, d]: [number, number, number],
  ) =>
    point(id, "temperature", {
      island,
      temperature_2m_celsius: c,
      temperature_2m_normal_celsius: n,
      temperature_2m_difference_celsius: d,
    });
  const wind = (id: string, [v, n, d]: [number, number, number]) =>
    point(id, "wind", {
      wind_speed_100m_kilometres_per_hour: v,
      wind_speed_100m_normal_kilometres_per_hour: n,
      wind_speed_100m_difference_percent: d,
    });
  await write(
    "weather_by_point_day",
    {
      point_id: "VARCHAR",
      question: "VARCHAR",
      island: "VARCHAR",
      temperature_2m_celsius: "DOUBLE",
      temperature_2m_normal_celsius: "DOUBLE",
      temperature_2m_difference_celsius: "DOUBLE",
      wind_speed_100m_kilometres_per_hour: "DOUBLE",
      wind_speed_100m_normal_kilometres_per_hour: "DOUBLE",
      wind_speed_100m_difference_percent: "DOUBLE",
    },
    [
      temperature("auckland", "NI", [10.354, 12.06, -1.706]),
      temperature("wellington", "NI", [7.162, 9.968, -2.806]),
      temperature("christchurch", "SI", [2.571, 6.404, -3.833]),
      wind("manawatu", [9.7, 22.8, -57.456]),
      wind("makara", [12.5, 17.5, -28.571]),
      wind("southland", [21, 20.6, 1.942]),
      point("pukaki", "rain"),
      point("taupo", "rain"),
      point("waikato", "solar"),
    ],
  );
  await write(
    "rain_by_point_week",
    {
      point_id: "VARCHAR",
      days: "INTEGER",
      precipitation_week_millimetres: "DOUBLE",
      precipitation_week_normal_millimetres: "DOUBLE",
      precipitation_week_difference_percent: "DOUBLE",
    },
    [
      {
        point_id: "pukaki",
        days: 7,
        precipitation_week_millimetres: 69.8,
        precipitation_week_normal_millimetres: 47.79,
        precipitation_week_difference_percent: 46.05,
      },
      {
        point_id: "taupo",
        days: 7,
        precipitation_week_millimetres: 29.2,
        precipitation_week_normal_millimetres: 33.3,
        precipitation_week_difference_percent: -12.31,
      },
    ],
  );
  await write("grid_load_day", { island: "VARCHAR", load_mwh: "DOUBLE" }, [
    { island: "NI", load_mwh: 80640 },
    { island: "SI", load_mwh: 42240 },
  ]);
  const baselineTypes = {
    subject_id: "VARCHAR",
    trading_period: "INTEGER",
    baseline_ready: "BOOLEAN",
    baseline_median: "DOUBLE",
  };
  const baseline = (subject: string, median: number) =>
    options.baselines?.[subject] ?? baselineRows(subject, periods, median);
  await write("demand_deviation_baselines", baselineTypes, [
    ...baseline("NI", 1400),
    ...baseline("SI", 800),
    ...baseline("NZ", 2200),
  ]);
  await write(
    "generation_by_fuel_day",
    { fuel_category: "VARCHAR", island: "VARCHAR", megawatt_hours: "DOUBLE" },
    [
      { fuel_category: "wind", island: "NI", megawatt_hours: 3000 },
      { fuel_category: "wind", island: "SI", megawatt_hours: 2000 },
      { fuel_category: "wind", island: null, megawatt_hours: 100 },
      { fuel_category: "hydro", island: "NI", megawatt_hours: 9000 },
    ],
  );
  await write("fuel_generation_change_baselines", baselineTypes, [
    ...baseline("wind|NI", 150),
    ...baseline("wind|SI", 100),
    ...baseline("hydro|NI", 400),
  ]);
}
