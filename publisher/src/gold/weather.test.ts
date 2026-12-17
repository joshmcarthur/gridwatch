import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { afterEach, beforeEach, expect, test } from "vitest";
import { runPublish } from "../runner.ts";
import { publishWeatherHourly } from "../silver/weather-hourly.ts";
import { publishWeatherNormals } from "../silver/weather-normals.ts";
import { periodsInTradingDate, periodToUtc } from "../trading-time.ts";
import { goldPartitionPath, shiftDate } from "./common.ts";
import { completenessView } from "./fixtures/completeness.ts";
import { writeParquet } from "./fixtures/parquet.ts";
import {
  DAY_TABLES,
  publishWeather,
  publishWeatherRainWeek,
  WEEK_TABLES,
  weather,
} from "./weather.ts";

const NORMALS_DATE = "2026-12-16";
const CELLS: Record<string, [number, number, number]> = {
  auckland: [-36.75, 174.75, 35],
  wellington: [-41.25, 175, 3],
  christchurch: [-43.5, 172.5, 11],
  manawatu: [-40.25, 175.75, 399],
  makara: [-41.25, 174.5, 0],
  southland: [-46, 169, 92],
  pukaki: [-43.75, 170, 2076],
  taupo: [-39, 176, 659],
  waikato: [-37.5, 175.5, 163],
};
const POINT_IDS = Object.keys(CELLS).sort();

let root: string;
let silverDir: string;
let goldDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gw-weather-"));
  silverDir = join(root, "silver");
  goldDir = join(root, "gold");
});
afterEach(() => rm(root, { recursive: true, force: true }));

interface Hour {
  t: number | null;
  w: number | null;
  r: number | null;
  s: number | null;
}

/**
 * Silver `weather_hourly` for the date: one row for each point and hour of the NZ day. `value`
 * gives the four values of a point at hour index `i` (0 based). `skip` drops a row.
 */
async function writeHourly(
  date: string,
  options: {
    value?: (point: string, i: number) => Partial<Hour>;
    skip?: (point: string, i: number) => boolean;
    sha?: string;
  } = {},
) {
  const hours = periodsInTradingDate(date) / 2;
  const rows = POINT_IDS.flatMap((point) =>
    Array.from({ length: hours }, (_, i) => {
      if (options.skip?.(point, i)) return [];
      const start = periodToUtc(date, 2 * i + 1).eventStartUtc;
      const [lat, lon, elevation] = CELLS[point] as [number, number, number];
      const v: Hour = {
        t: 10,
        w: 20,
        r: 0.5,
        s: 100,
        ...options.value?.(point, i),
      };
      return [
        {
          trading_date: date,
          point_id: point,
          event_start_utc: start.toString(),
          event_end_utc: start.add({ hours: 1 }).toString(),
          cell_latitude: lat,
          cell_longitude: lon,
          elevation_metres: elevation,
          temperature_2m_celsius: v.t,
          wind_speed_100m_kilometres_per_hour: v.w,
          precipitation_millimetres: v.r,
          shortwave_radiation_watts_per_square_metre: v.s,
          bronze_sha256: options.sha ?? "hourly-sha",
        },
      ];
    }).flat(),
  );
  await writeParquet(
    join(silverDir, "weather_hourly", `trading_date=${date}`, "data.parquet"),
    {
      trading_date: "DATE",
      point_id: "VARCHAR",
      event_start_utc: "TIMESTAMPTZ",
      event_end_utc: "TIMESTAMPTZ",
      cell_latitude: "DOUBLE",
      cell_longitude: "DOUBLE",
      elevation_metres: "DOUBLE",
      temperature_2m_celsius: "DOUBLE",
      wind_speed_100m_kilometres_per_hour: "DOUBLE",
      precipitation_millimetres: "DOUBLE",
      shortwave_radiation_watts_per_square_metre: "DOUBLE",
      bronze_sha256: "VARCHAR",
    },
    rows,
  );
}

interface Normal {
  t: number;
  w: number;
  r: number;
  rw: number;
  s: number;
  lat: number;
}

/**
 * A silver `weather_normals` snapshot: one row for each point and month. The temperature normal
 * is the month number, so a wrong month shows in the difference. `override` changes a row;
 * `omit` drops one.
 */
async function writeNormals(
  snapshot: string = NORMALS_DATE,
  options: {
    override?: (point: string, month: number) => Partial<Normal>;
    omit?: (point: string, month: number) => boolean;
    sha?: string;
  } = {},
) {
  const rows = POINT_IDS.flatMap((point) =>
    Array.from({ length: 12 }, (_, i) => i + 1).flatMap((month) => {
      if (options.omit?.(point, month)) return [];
      const [lat, lon, elevation] = CELLS[point] as [number, number, number];
      const n: Normal = {
        t: month,
        w: 20,
        r: 4,
        rw: 28,
        s: 1000,
        lat,
        ...options.override?.(point, month),
      };
      return [
        {
          snapshot_date: snapshot,
          point_id: point,
          month,
          cell_latitude: n.lat,
          cell_longitude: lon,
          elevation_metres: elevation,
          temperature_2m_celsius: n.t,
          wind_speed_100m_kilometres_per_hour: n.w,
          precipitation_day_millimetres: n.r,
          precipitation_week_millimetres: n.rw,
          shortwave_radiation_day_watt_hours_per_square_metre: n.s,
          bronze_sha256: options.sha ?? "normals-sha",
        },
      ];
    }),
  );
  await writeParquet(
    join(
      silverDir,
      "weather_normals",
      `snapshot_date=${snapshot}`,
      "data.parquet",
    ),
    {
      snapshot_date: "DATE",
      point_id: "VARCHAR",
      month: "INTEGER",
      cell_latitude: "DOUBLE",
      cell_longitude: "DOUBLE",
      elevation_metres: "DOUBLE",
      temperature_2m_celsius: "DOUBLE",
      wind_speed_100m_kilometres_per_hour: "DOUBLE",
      precipitation_day_millimetres: "DOUBLE",
      precipitation_week_millimetres: "DOUBLE",
      shortwave_radiation_day_watt_hours_per_square_metre: "DOUBLE",
      bronze_sha256: "VARCHAR",
    },
    rows,
  );
}

type Row = Record<string, unknown>;

async function readTable(table: string, date: string): Promise<Row[]> {
  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run("SET TimeZone = 'UTC'");
    const reader = await connection.runAndReadAll(
      `SELECT * FROM read_parquet('${goldPartitionPath(goldDir, table, date)}')`,
    );
    return reader.getRowObjectsJson() as Row[];
  } finally {
    connection.closeSync();
  }
}

const publish = (date: string, view = completenessView()) =>
  publishWeather({ silverDir, goldDir, completeness: view, date });

async function dayRows(date: string) {
  const rows = await readTable(DAY_TABLES[0], date);
  const byPoint = (id: string) => {
    const row = rows.find((r) => r.point_id === id);
    if (!row) throw new Error(`no row for ${id}`);
    return row;
  };
  return { rows, byPoint };
}

const JULY_DAY = "2026-07-26";

// Catches: a sign error, a ratio without 100, and a difference against the wrong value.
test("the day value, the normal and the difference are the hand values", async () => {
  await writeHourly(JULY_DAY, {
    value: (point, i) =>
      point === "christchurch"
        ? { t: i, w: 10, r: 0.25, s: 50 }
        : point === "wellington"
          ? { t: 3 }
          : {},
  });
  await writeNormals();
  const result = await publish(JULY_DAY);
  expect(result).toMatchObject({ status: "complete", rows: 9 });
  const { byPoint } = await dayRows(JULY_DAY);
  const christchurch = byPoint("christchurch");
  expect(christchurch).toMatchObject({
    trading_date: JULY_DAY,
    hours: 24,
    normals_snapshot_date: NORMALS_DATE,
    temperature_2m_celsius: 11.5,
    temperature_2m_normal_celsius: 7,
    temperature_2m_difference_celsius: 4.5,
    wind_speed_100m_kilometres_per_hour: 10,
    wind_speed_100m_normal_kilometres_per_hour: 20,
    wind_speed_100m_difference_percent: -50,
    precipitation_day_millimetres: 6,
    precipitation_day_normal_millimetres: 4,
    precipitation_day_difference_percent: 50,
    shortwave_radiation_day_watt_hours_per_square_metre: 1200,
    shortwave_radiation_day_normal_watt_hours_per_square_metre: 1000,
    shortwave_radiation_day_difference_percent: 20,
    analysis_version: 1,
    inputs_complete: true,
  });
  // A value below the normal is a negative difference.
  expect(byPoint("wellington").temperature_2m_difference_celsius).toBe(-4);
});

// Catches: a wrong tie mapping and a dropped point.
test("each row carries the tie of its point, and the nine points are in point_id order", async () => {
  await writeHourly(JULY_DAY);
  await writeNormals();
  await publish(JULY_DAY);
  const { rows, byPoint } = await dayRows(JULY_DAY);
  expect(rows.map((r) => r.point_id)).toEqual(POINT_IDS);
  expect(byPoint("christchurch")).toMatchObject({
    question: "temperature",
    island: "SI",
    points_of_connection: [],
    hmd_site: null,
  });
  expect(byPoint("auckland").island).toBe("NI");
  expect(byPoint("manawatu")).toMatchObject({
    question: "wind",
    island: null,
    points_of_connection: [
      "TWC2201",
      "LTN0331",
      "BPE0331",
      "LTN2201",
      "WDV1101",
    ],
    hmd_site: null,
  });
  expect(byPoint("pukaki")).toMatchObject({
    question: "rain",
    points_of_connection: [],
    hmd_site: "PKI",
  });
  expect(byPoint("taupo").hmd_site).toBe("TPO");
  expect(byPoint("waikato")).toMatchObject({
    question: "solar",
    points_of_connection: ["WHU1101"],
  });
});

// Catches: a fixed 24 hours (a 23-hour day would have 24 expected rows and be incomplete).
test("DST start (27 Sep 2026): 23 hours, and 23 rows are a complete day", async () => {
  expect(periodsInTradingDate("2026-09-27")).toBe(46);
  await writeHourly("2026-09-27", {
    value: (point, i) => (point === "auckland" ? { t: i } : {}),
  });
  await writeNormals();
  expect(await publish("2026-09-27")).toMatchObject({ status: "complete" });
  const { byPoint } = await dayRows("2026-09-27");
  expect(byPoint("auckland")).toMatchObject({
    hours: 23,
    temperature_2m_celsius: 11,
    precipitation_day_millimetres: 11.5,
    inputs_complete: true,
  });
});

// Catches: a fixed 24 hours, and a cap on the number of rows.
test("DST end (5 Apr 2026): 25 hours, and the mean uses 25 values", async () => {
  expect(periodsInTradingDate("2026-04-05")).toBe(50);
  await writeHourly("2026-04-05", {
    value: (point, i) => (point === "auckland" ? { t: i } : {}),
  });
  await writeNormals();
  expect(await publish("2026-04-05")).toMatchObject({ status: "complete" });
  const { byPoint } = await dayRows("2026-04-05");
  expect(byPoint("auckland")).toMatchObject({
    hours: 25,
    temperature_2m_celsius: 12,
    precipitation_day_millimetres: 12.5,
    shortwave_radiation_day_watt_hours_per_square_metre: 2500,
    inputs_complete: true,
  });
});

// Catches: a missing hour that is not flagged (the status check cannot catch it: the view says
// complete), and a partial sum or mean shown as the day value.
test("a missing hour: that point has null values and is not complete, the other points are", async () => {
  await writeHourly(JULY_DAY, {
    skip: (point, i) => point === "taupo" && i === 5,
  });
  await writeNormals();
  const result = await publish(JULY_DAY);
  expect(result).toMatchObject({
    status: "partial",
    rows: 9,
    missingPeriods: [],
  });
  const { rows, byPoint } = await dayRows(JULY_DAY);
  const taupo = byPoint("taupo");
  expect(taupo.inputs_complete).toBe(false);
  for (const column of [
    "temperature_2m_celsius",
    "wind_speed_100m_kilometres_per_hour",
    "precipitation_day_millimetres",
    "shortwave_radiation_day_watt_hours_per_square_metre",
    "temperature_2m_difference_celsius",
  ])
    expect(taupo[column]).toBeNull();
  expect(
    rows.filter((r) => r.inputs_complete === true).map((r) => r.point_id),
  ).toEqual(POINT_IDS.filter((id) => id !== "taupo"));
});

// Catches: a partial mean (avg ignores a null) and a missing per-value check.
test("a null hour: that value and its difference are null, the other values are kept, the row is not complete", async () => {
  await writeHourly(JULY_DAY, {
    value: (point, i) => (point === "wellington" && i === 3 ? { t: null } : {}),
  });
  await writeNormals();
  expect(await publish(JULY_DAY)).toMatchObject({ status: "partial" });
  const wellington = (await dayRows(JULY_DAY)).byPoint("wellington");
  expect(wellington.temperature_2m_celsius).toBeNull();
  expect(wellington.temperature_2m_difference_celsius).toBeNull();
  expect(wellington.temperature_2m_normal_celsius).toBe(7);
  expect(wellington.wind_speed_100m_kilometres_per_hour).toBe(20);
  expect(wellington.inputs_complete).toBe(false);
});

// Catches: a missing status check (the row rule cannot catch it: every row is full).
test("a silver status other than complete makes every row not complete and keeps the values", async () => {
  await writeHourly(JULY_DAY);
  await writeNormals();
  const result = await publish(
    JULY_DAY,
    completenessView([["weather_hourly", JULY_DAY, "partial"]]),
  );
  expect(result).toMatchObject({ status: "partial", rows: 9 });
  const { rows } = await dayRows(JULY_DAY);
  expect(rows.every((r) => r.inputs_complete === false)).toBe(true);
  expect(rows.every((r) => r.temperature_2m_celsius === 10)).toBe(true);
});

// Catches: a month taken from the UTC date (the first hour of NZ 1 July starts on UTC 30 June),
// and a division by zero (Infinity or NaN in Parquet).
test("the month is the NZ month, and a zero normal gives a null percent and no flag", async () => {
  await writeHourly("2026-07-01");
  await writeNormals(NORMALS_DATE, {
    override: (point, month) =>
      point === "pukaki" && month === 7 ? { r: 0 } : {},
  });
  expect(await publish("2026-07-01")).toMatchObject({ status: "complete" });
  const { byPoint } = await dayRows("2026-07-01");
  expect(byPoint("auckland").temperature_2m_normal_celsius).toBe(7);
  expect(byPoint("auckland").temperature_2m_difference_celsius).toBe(3);
  const pukaki = byPoint("pukaki");
  expect(pukaki.precipitation_day_normal_millimetres).toBe(0);
  expect(pukaki.precipitation_day_difference_percent).toBeNull();
  expect(pukaki.temperature_2m_difference_celsius).toBe(3);
  expect(pukaki.inputs_complete).toBe(true);
});

// Catches: a comparison against a normal of another cell, and a row with no normal.
test("a normals row with another cell, or no normals row, makes only that point not complete", async () => {
  await writeHourly(JULY_DAY);
  await writeNormals(NORMALS_DATE, {
    override: (point, month) =>
      point === "makara" && month === 7 ? { lat: -41.5 } : {},
    omit: (point, month) => point === "southland" && month === 7,
  });
  expect(await publish(JULY_DAY)).toMatchObject({ status: "partial" });
  const { rows, byPoint } = await dayRows(JULY_DAY);
  expect(byPoint("makara").inputs_complete).toBe(false);
  expect(byPoint("southland")).toMatchObject({
    inputs_complete: false,
    temperature_2m_normal_celsius: null,
    temperature_2m_difference_celsius: null,
    wind_speed_100m_difference_percent: null,
  });
  expect(
    rows.filter((r) => r.inputs_complete === false).map((r) => r.point_id),
  ).toEqual(["makara", "southland"]);
});

const FIXTURE = join(
  import.meta.dirname,
  "..",
  "silver",
  "fixtures",
  "weather-hourly",
  "archive.json",
);

// Catches: any drift between the gold day rule and the normals day rule. The normals over one day
// of the real response must equal the gold day value.
test.each([
  ["a 24-hour day", "2026-09-26"],
  ["the 23-hour DST start day", "2026-09-27"],
])(
  "the gold day value equals the normals over that day, %s",
  async (_name, date) => {
    const bronzeDir = join(root, "bronze");
    const text = await readFile(FIXTURE, "utf8");
    const sha256 = createHash("sha256").update(text).digest("hex");
    const store = async (dataset: string, extra: object) => {
      await mkdir(join(bronzeDir, dataset, sha256), { recursive: true });
      await writeFile(join(bronzeDir, dataset, sha256, "archive"), text);
      await appendFile(
        join(bronzeDir, "manifest.jsonl"),
        `${JSON.stringify({
          dataset,
          status: "new",
          retrieved_at: "2026-12-16T00:00:01.000Z",
          sha256,
          path: `${dataset}/${sha256}/archive`,
          ...extra,
        })}\n`,
      );
    };
    await store("weather_hourly", { trading_dates: [date] });
    await store("weather_normals", {
      source_url: "https://example.test/archive",
      trading_dates: [NORMALS_DATE],
    });
    expect(
      await publishWeatherHourly({ bronzeDir, silverDir, date }),
    ).toMatchObject({ status: "complete" });
    expect(
      await publishWeatherNormals({
        bronzeDir,
        silverDir,
        date: NORMALS_DATE,
        period: { from: date, to: date },
      }),
    ).toMatchObject({ status: "complete", rows: 9 });

    expect(await publish(date)).toMatchObject({ status: "complete", rows: 9 });
    const { rows } = await dayRows(date);
    expect(rows.map((r) => r.point_id)).toEqual(POINT_IDS);
    for (const row of rows) {
      expect(row.hours).toBe(date === "2026-09-27" ? 23 : 24);
      for (const [value, normal] of [
        ["temperature_2m_celsius", "temperature_2m_normal_celsius"],
        [
          "wind_speed_100m_kilometres_per_hour",
          "wind_speed_100m_normal_kilometres_per_hour",
        ],
        [
          "precipitation_day_millimetres",
          "precipitation_day_normal_millimetres",
        ],
        [
          "shortwave_radiation_day_watt_hours_per_square_metre",
          "shortwave_radiation_day_normal_watt_hours_per_square_metre",
        ],
      ] as const) {
        expect(row[value]).not.toBeNull();
        expect(Number(row[value])).toBeCloseTo(Number(row[normal]), 9);
      }
      expect(Number(row.temperature_2m_difference_celsius)).toBeCloseTo(0, 9);
      expect(row.inputs_complete).toBe(true);
    }
  },
);

// Catches: normals outside the fingerprint, an order that is not total, and a made-up row for an
// unpublished day.
test("the runner rebuilds on a new normals snapshot, keeps the bytes of a rerun, and writes no row for a day with no hourly silver", async () => {
  await writeHourly(JULY_DAY);
  await writeNormals();
  const run = async () => {
    const [summary] = await runPublish({
      bronzeDir: join(root, "bronze"),
      silverDir,
      goldDir,
      registry: [weather],
      only: [weather.id],
    });
    if (!summary) throw new Error("no summary");
    return summary;
  };
  const path = goldPartitionPath(goldDir, DAY_TABLES[0], JULY_DAY);

  expect(await run()).toMatchObject({ published: 1, upToDate: 0, failed: [] });
  const first = await readFile(path);
  expect(await run()).toMatchObject({ published: 0, upToDate: 1 });
  expect(await readFile(path)).toEqual(first);
  expect(
    existsSync(goldPartitionPath(goldDir, DAY_TABLES[0], "2026-07-27")),
  ).toBe(false);

  // A snapshot after the date is not read by it. One on or before it is.
  await writeNormals("2027-01-01", { sha: "normals-late" });
  expect(await run()).toMatchObject({ published: 0, upToDate: 1 });
  await writeNormals("2026-07-20", { sha: "normals-new" });
  expect(await run()).toMatchObject({ published: 1, upToDate: 0 });
  expect(
    (await dayRows(JULY_DAY)).byPoint("auckland").normals_snapshot_date,
  ).toBe("2026-07-20");
});

interface DayRow {
  rain: number | null;
  complete: boolean;
  snapshot: string;
}

/** A gold `weather_by_point_day` partition, with only the columns that the week reads. */
async function writeDay(
  date: string,
  value: (point: string) => Partial<DayRow> = () => ({}),
) {
  await writeParquet(
    join(goldDir, DAY_TABLES[0], `trading_date=${date}`, "data.parquet"),
    {
      trading_date: "DATE",
      point_id: "VARCHAR",
      precipitation_day_millimetres: "DOUBLE",
      normals_snapshot_date: "DATE",
      inputs_complete: "BOOLEAN",
      inputs_sha256: "VARCHAR",
    },
    POINT_IDS.map((point) => {
      const v: DayRow = {
        rain: 1,
        complete: true,
        snapshot: NORMALS_DATE,
        ...value(point),
      };
      return {
        trading_date: date,
        point_id: point,
        precipitation_day_millimetres: v.rain,
        normals_snapshot_date: v.snapshot,
        inputs_complete: v.complete,
        inputs_sha256: `day-${date}`,
      };
    }),
  );
}

/** The 7 NZ days that end on `date`, each written with `value`. `skip` leaves a day out. */
async function writeWeek(
  date: string,
  value: (point: string, offset: number) => Partial<DayRow> = () => ({}),
  skip: number[] = [],
) {
  for (let offset = -6; offset <= 0; offset++)
    if (!skip.includes(offset))
      await writeDay(shiftDate(date, offset), (point) => value(point, offset));
}

const publishWeek = (date: string) =>
  publishWeatherRainWeek({
    silverDir,
    goldDir,
    completeness: completenessView(),
    date,
  });

const weekRows = async (date: string) => {
  const rows = await readTable(WEEK_TABLES[0], date);
  const byPoint = (id: string) => {
    const row = rows.find((r) => r.point_id === id);
    if (!row) throw new Error(`no row for ${id}`);
    return row;
  };
  return { rows, byPoint };
};

// Catches: a 6- or 8-day window, and rows for points that are not rain points.
test("the week: only the two rain points, the sum of 7 days, the week normal of the month, the percent", async () => {
  await writeNormals();
  await writeWeek(JULY_DAY, (point, offset) => ({
    rain: point === "pukaki" ? offset + 8 : 1,
  }));
  const result = await publishWeek(JULY_DAY);
  expect(result).toMatchObject({ status: "complete", rows: 2 });
  const { rows, byPoint } = await weekRows(JULY_DAY);
  expect(rows.map((r) => r.point_id)).toEqual(["pukaki", "taupo"]);
  expect(byPoint("pukaki")).toMatchObject({
    trading_date: JULY_DAY,
    hmd_site: "PKI",
    days: 7,
    normals_snapshot_date: NORMALS_DATE,
    precipitation_week_millimetres: 35,
    precipitation_week_normal_millimetres: 28,
    precipitation_week_difference_percent: 25,
    analysis_version: 1,
    inputs_complete: true,
  });
  expect(byPoint("taupo")).toMatchObject({
    hmd_site: "TPO",
    days: 7,
    precipitation_week_millimetres: 7,
    precipitation_week_difference_percent: -75,
    inputs_complete: true,
  });
});

// Catches: a partial sum shown as a week.
test("a week with an absent day has days 6, a null sum and is not complete", async () => {
  await writeNormals();
  await writeWeek(JULY_DAY, () => ({}), [-3]);
  expect(await publishWeek(JULY_DAY)).toMatchObject({ status: "partial" });
  const pukaki = (await weekRows(JULY_DAY)).byPoint("pukaki");
  expect(pukaki.days).toBe(6);
  expect(pukaki.precipitation_week_millimetres).toBeNull();
  expect(pukaki.precipitation_week_difference_percent).toBeNull();
  expect(pukaki.inputs_complete).toBe(false);
});

// Catches: a partial sum when a day has no rain value (the row count is 7 but the values are 6).
test("a day with a null rain value gives a null sum", async () => {
  await writeNormals();
  await writeWeek(JULY_DAY, (point, offset) =>
    point === "taupo" && offset === -2 ? { rain: null, complete: false } : {},
  );
  await publishWeek(JULY_DAY);
  const { byPoint } = await weekRows(JULY_DAY);
  expect(byPoint("taupo").days).toBe(7);
  expect(byPoint("taupo").precipitation_week_millimetres).toBeNull();
  expect(byPoint("pukaki").precipitation_week_millimetres).toBe(7);
});

// Catches: a missing flag check (the sum is right, so only the flag shows it).
test("a day that is not complete keeps the sum and makes the week not complete", async () => {
  await writeNormals();
  await writeWeek(JULY_DAY, (point, offset) =>
    point === "pukaki" && offset === -2 ? { complete: false } : {},
  );
  await publishWeek(JULY_DAY);
  const { byPoint } = await weekRows(JULY_DAY);
  expect(byPoint("pukaki").precipitation_week_millimetres).toBe(7);
  expect(byPoint("pukaki").inputs_complete).toBe(false);
  expect(byPoint("taupo").inputs_complete).toBe(true);
});

// Catches: a week summed across a point change (two cells against one normal).
test("a day built against another normals snapshot keeps the sum and makes the week not complete", async () => {
  await writeNormals();
  await writeWeek(JULY_DAY, (point, offset) =>
    point === "taupo" && offset === -5 ? { snapshot: "2026-07-01" } : {},
  );
  await publishWeek(JULY_DAY);
  const { byPoint } = await weekRows(JULY_DAY);
  expect(byPoint("taupo").precipitation_week_millimetres).toBe(7);
  expect(byPoint("taupo").inputs_complete).toBe(false);
  expect(byPoint("pukaki").inputs_complete).toBe(true);
});

// Catches: the month taken from the first day of the window (27 Jul) instead of the date.
test("a window across a month end takes the week normal of the month of the date", async () => {
  await writeNormals(NORMALS_DATE, {
    override: (_point, month) => ({ rw: month * 10 }),
  });
  await writeWeek("2026-08-02");
  await publishWeek("2026-08-02");
  const { byPoint } = await weekRows("2026-08-02");
  expect(byPoint("pukaki").precipitation_week_normal_millimetres).toBe(80);
  expect(byPoint("pukaki").days).toBe(7);
});
