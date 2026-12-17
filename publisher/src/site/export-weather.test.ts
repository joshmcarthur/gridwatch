import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { goldPartitionPath } from "../gold/common.ts";
import { completenessView } from "../gold/fixtures/completeness.ts";
import { writeParquet } from "../gold/fixtures/parquet.ts";
import {
  type BaselineRow,
  baselineRows,
  writeWeatherGold,
} from "../gold/fixtures/weather-gold.ts";
import { periodsInTradingDate, periodToUtc } from "../trading-time.ts";
import { WEATHER_POINTS } from "../weather-points.ts";
import { assertSiteDay } from "./contract.ts";
import { buildSiteDay } from "./export.ts";

const DATE = "2026-07-26";
/** The Sunday that the clocks go back: 50 periods. */
const DST_END = "2026-04-05";

let goldDir = "";
let silverDir = "";

beforeEach(async () => {
  goldDir = await mkdtemp(join(tmpdir(), "gw-export-weather-"));
  silverDir = await mkdtemp(join(tmpdir(), "gw-export-weather-silver-"));
});
afterEach(async () => {
  for (const dir of [goldDir, silverDir])
    if (dir !== "") await rm(dir, { recursive: true, force: true });
  goldDir = "";
  silverDir = "";
});

const build = (date = DATE) =>
  buildSiteDay({ goldDir, silverDir, date, completeness: completenessView() });

/** Silver `weather_hourly` for a date: every point, every hour. Temperature is the hour index. */
async function writeHourlySilver(date: string) {
  const hours = periodsInTradingDate(date) / 2;
  const rows = WEATHER_POINTS.flatMap((point) =>
    Array.from({ length: hours }, (_, i) => ({
      point_id: point.id,
      event_start_utc: periodToUtc(date, 2 * i + 1).eventStartUtc.toString(),
      temperature_2m_celsius: i + 0.123,
      wind_speed_100m_kilometres_per_hour: i === 3 ? null : 20,
      precipitation_millimetres: 0.5,
      shortwave_radiation_watts_per_square_metre: 100,
    })),
  );
  await writeParquet(
    join(silverDir, "weather_hourly", `trading_date=${date}`, "data.parquet"),
    {
      point_id: "VARCHAR",
      event_start_utc: "TIMESTAMPTZ",
      temperature_2m_celsius: "DOUBLE",
      wind_speed_100m_kilometres_per_hour: "DOUBLE",
      precipitation_millimetres: "DOUBLE",
      shortwave_radiation_watts_per_square_metre: "DOUBLE",
    },
    rows,
  );
}

test("weather carries the point rows, grid load and wind output against usual, rounded", async () => {
  await writeWeatherGold(goldDir, DATE);
  const day = await build();
  assertSiteDay(day);
  const weather = day.weather;
  expect(weather).toMatchObject({
    state: "complete",
    analysis_version: 1,
    inputs_sha256: `sha-${DATE}`,
    silver_tables: ["weather_hourly"],
    datasets: [],
  });
  // Christchurch is an SI temperature point. Values are rounded to 2 dp.
  expect(weather?.temperature.map((row) => row.point_id)).toEqual([
    "auckland",
    "wellington",
    "christchurch",
  ]);
  expect(weather?.temperature[2]).toEqual({
    point_id: "christchurch",
    name: "Christchurch",
    island: "SI",
    celsius: 2.57,
    normal_celsius: 6.4,
    difference_celsius: -3.83,
    inputs_complete: true,
  });
  expect(weather?.wind[0]).toMatchObject({
    point_id: "manawatu",
    kilometres_per_hour: 9.7,
    normal_kilometres_per_hour: 22.8,
    difference_percent: -57.46,
  });
  expect(weather?.rain_week[0]).toEqual({
    point_id: "pukaki",
    name: "Pukaki / Aoraki",
    days: 7,
    millimetres: 69.8,
    normal_millimetres: 47.79,
    difference_percent: 46.05,
    inputs_complete: true,
  });
  // 48 SI medians of 800 are 38,400 MWh. 42,240 is 10 % above that.
  expect(weather?.grid_load).toEqual([
    {
      island: "NI",
      megawatt_hours: 80640,
      usual_megawatt_hours: 67200,
      difference_percent: 20,
      inputs_complete: true,
    },
    {
      island: "SI",
      megawatt_hours: 42240,
      usual_megawatt_hours: 38400,
      difference_percent: 10,
      inputs_complete: true,
    },
  ]);
  // Wind: 3,000 + 2,000 MWh (the island-less row is left out). The medians are in MW over
  // 30 minutes: (48 x 150 + 48 x 100) / 2 = 6,000 MWh.
  expect(weather?.wind_generation).toEqual({
    megawatt_hours: 5000,
    usual_megawatt_hours: 6000,
    difference_percent: -16.67,
    inputs_complete: true,
  });
  // Solar has no day value. It is only in the hourly series.
  expect(
    JSON.stringify([weather?.temperature, weather?.wind, weather?.rain_week]),
  ).not.toContain("waikato");
});

test("hourly holds every point for each hour of the day, in point order, rounded", async () => {
  await writeWeatherGold(goldDir, DATE);
  await writeHourlySilver(DATE);
  const day = await build();
  assertSiteDay(day);
  const hourly = day.weather?.hourly ?? [];
  expect(hourly.map((row) => row.point_id)).toEqual(
    WEATHER_POINTS.map((point) => point.id),
  );
  expect(hourly.map((row) => row.question)).toEqual([
    "temperature",
    "temperature",
    "temperature",
    "wind",
    "wind",
    "wind",
    "rain",
    "rain",
    "solar",
  ]);
  // The map draws the requested point, not the cell the source returned.
  expect([hourly[0]?.latitude, hourly[0]?.longitude]).toEqual([-36.85, 174.76]);
  expect(hourly[0]?.temperature_celsius).toHaveLength(24);
  expect(hourly[0]?.temperature_celsius.slice(0, 2)).toEqual([0.12, 1.12]);
  // A null stays null: the site never turns a gap into a zero.
  expect(hourly[0]?.wind_kilometres_per_hour[3]).toBeNull();
});

test("hourly has 25 hours on the day the clocks go back, so it matches 50 periods", async () => {
  await writeWeatherGold(goldDir, DST_END);
  await writeHourlySilver(DST_END);
  const day = await build(DST_END);
  assertSiteDay(day);
  expect(day.weather?.hourly?.[0]?.temperature_celsius).toHaveLength(25);
});

test("hourly is empty when silver has no partition for the date", async () => {
  await writeWeatherGold(goldDir, DATE);
  const day = await build();
  assertSiteDay(day);
  expect(day.weather?.hourly).toEqual([]);
});

test("a date with no weather gold is missing with no rows, even when grid load is there", async () => {
  await writeWeatherGold(goldDir, DATE, {
    tables: [
      "grid_load_day",
      "demand_deviation_baselines",
      "generation_by_fuel_day",
      "fuel_generation_change_baselines",
    ],
  });
  const day = await build();
  assertSiteDay(day);
  expect(day.weather).toMatchObject({
    state: "missing",
    analysis_version: null,
    inputs_sha256: null,
    temperature: [],
    wind: [],
    rain_week: [],
    grid_load: [],
    wind_generation: null,
    hourly: [],
  });
});

const baselineCases: Array<[string, string, BaselineRow[], string?]> = [
  [
    "the DST-end day, where two medians are null",
    DST_END,
    baselineRows("SI", 50, 800).map((row) =>
      row.trading_period >= 49 ? { ...row, baseline_median: null } : row,
    ),
  ],
  [
    "a period that is not ready",
    DATE,
    baselineRows("SI", 48, 800).map((row) =>
      row.trading_period === 10 ? { ...row, baseline_ready: false } : row,
    ),
  ],
  [
    "47 rows for a 48-period day, every row ready with a median",
    DATE,
    baselineRows("SI", 47, 800),
  ],
  [
    "a baseline row that is not complete",
    DATE,
    baselineRows("SI", 48, 800).map((row) =>
      row.trading_period === 20 ? { ...row, inputs_complete: false } : row,
    ),
  ],
];

test.each(baselineCases)(
  "a partial usual day is never shown: %s",
  async (_name, date, siRows) => {
    await writeWeatherGold(goldDir, date, {
      baselines: {
        SI: siRows,
        NI: baselineRows("NI", date === DST_END ? 50 : 48, 1400),
      },
    });
    const day = await build(date);
    assertSiteDay(day);
    const [ni, si] = day.weather?.grid_load ?? [];
    expect(si).toEqual({
      island: "SI",
      megawatt_hours: 42240,
      usual_megawatt_hours: null,
      difference_percent: null,
      inputs_complete: false,
    });
    // The other island is whole, so it keeps its sum.
    expect(ni).toMatchObject({
      island: "NI",
      usual_megawatt_hours: date === DST_END ? 70000 : 67200,
      inputs_complete: true,
    });
  },
);

test("a wind baseline with a missing period leaves wind output without a usual day", async () => {
  await writeWeatherGold(goldDir, DATE, {
    baselines: { "wind|SI": baselineRows("wind|SI", 47, 100) },
  });
  const day = await build();
  assertSiteDay(day);
  expect(day.weather?.wind_generation).toEqual({
    megawatt_hours: 5000,
    usual_megawatt_hours: null,
    difference_percent: null,
    inputs_complete: false,
  });
});

test("the validator rejects a bad island and a complete row with a null number, each by path", async () => {
  await writeWeatherGold(goldDir, DATE);
  const day = await build();
  assertSiteDay(day);
  const badIsland = structuredClone(day);
  const [temperature] = badIsland.weather?.temperature ?? [];
  if (!temperature) throw new Error("no temperature row");
  (temperature as { island: string }).island = "XX";
  expect(() => assertSiteDay(badIsland)).toThrow(
    "weather.temperature[0].island",
  );

  const noNumber = structuredClone(day);
  const [row] = noNumber.weather?.temperature ?? [];
  if (!row) throw new Error("no temperature row");
  row.celsius = null;
  expect(() => assertSiteDay(noNumber)).toThrow(
    "weather.temperature[0].celsius: a complete row has every number",
  );
});

test("a gold rain row that is complete with a null percent is written as incomplete, and the day validates", async () => {
  await writeWeatherGold(goldDir, DATE);
  // The normal is 0, so gold has a null percent on a complete row.
  await writeParquet(
    goldPartitionPath(goldDir, "rain_by_point_week", DATE),
    {
      point_id: "VARCHAR",
      days: "INTEGER",
      precipitation_week_millimetres: "DOUBLE",
      precipitation_week_normal_millimetres: "DOUBLE",
      precipitation_week_difference_percent: "DOUBLE",
      analysis_version: "INTEGER",
      inputs_sha256: "VARCHAR",
      inputs_complete: "BOOLEAN",
    },
    [
      {
        point_id: "pukaki",
        days: 7,
        precipitation_week_millimetres: 3,
        precipitation_week_normal_millimetres: 0,
        precipitation_week_difference_percent: null,
        analysis_version: 1,
        inputs_sha256: `sha-${DATE}`,
        inputs_complete: true,
      },
    ],
  );
  const day = await build();
  assertSiteDay(day);
  expect(day.weather?.rain_week).toEqual([
    {
      point_id: "pukaki",
      name: "Pukaki / Aoraki",
      days: 7,
      millimetres: 3,
      normal_millimetres: 0,
      difference_percent: null,
      inputs_complete: false,
    },
  ]);
});
