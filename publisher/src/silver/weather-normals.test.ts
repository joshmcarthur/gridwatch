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
import { eachDate } from "../date-range.ts";
import { DATASET, publishWeatherNormals } from "./weather-normals.ts";

interface Place {
  latitude: number;
  longitude: number;
  elevation: number | null;
  location_id?: number;
  utc_offset_seconds: number;
  timezone: string;
  hourly_units: Record<string, string>;
  hourly: Record<string, Array<string | number | null>>;
}
type Values = [temperature: number, wind: number, rain: number, sun: number];

const FIXTURE = join(
  import.meta.dirname,
  "fixtures",
  "weather-hourly",
  "archive.json",
);
const SNAPSHOT = "2026-12-16";
const CELLS: Array<[string, number, number, number]> = [
  ["auckland", -36.75, 174.75, 35],
  ["wellington", -41.25, 175, 3],
  ["christchurch", -43.5, 172.5, 11],
  ["manawatu", -40.25, 175.75, 399],
  ["makara", -41.25, 174.5, 0],
  ["southland", -46, 169, 92],
  ["pukaki", -43.75, 170, 2076],
  ["taupo", -39, 176, 659],
  ["waikato", -37.5, 175.5, 163],
];

let root: string;
let bronzeDir: string;
let silverDir: string;
let urlCounter: number;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gw-normals-"));
  bronzeDir = join(root, "bronze");
  silverDir = join(root, "silver");
  urlCounter = 0;
});
afterEach(() => rm(root, { recursive: true, force: true }));

/**
 * A response of the nine points for the UTC dates `from` to `to`. `value` gives the four values
 * of a point at a source time `T` (the end of the hour), as `YYYY-MM-DDTHH:00`.
 */
function response(
  from: string,
  to: string,
  value: (idx: number, time: string) => Values | null = () => [0, 0, 0, 0],
): Place[] {
  const times = eachDate(from, to).flatMap((day) =>
    Array.from(
      { length: 24 },
      (_, h) => `${day}T${String(h).padStart(2, "0")}:00`,
    ),
  );
  return CELLS.map(([, latitude, longitude, elevation], idx) => {
    const rows = times.map((t) => value(idx, t));
    const column = (k: number) =>
      rows.map((r) => (r ? (r[k] as number) : null));
    return {
      latitude,
      longitude,
      elevation,
      ...(idx === 0 ? {} : { location_id: idx }),
      utc_offset_seconds: 0,
      timezone: "GMT",
      hourly_units: {
        time: "iso8601",
        temperature_2m: "°C",
        wind_speed_100m: "km/h",
        precipitation: "mm",
        shortwave_radiation: "W/m²",
      },
      hourly: {
        time: times,
        temperature_2m: column(0),
        wind_speed_100m: column(1),
        precipitation: column(2),
        shortwave_radiation: column(3),
      },
    };
  });
}

/** Store a response in bronze the way the collector does. Returns its sha. */
async function archive(
  places: Place[] | string,
  options: { url?: string; date?: string; retrievedAt?: string } = {},
) {
  const text = typeof places === "string" ? places : JSON.stringify(places);
  const sha256 = createHash("sha256").update(text).digest("hex");
  const path = `${DATASET}/${sha256}/archive`;
  await mkdir(join(bronzeDir, DATASET, sha256), { recursive: true });
  await writeFile(join(bronzeDir, path), text);
  await appendFile(
    join(bronzeDir, "manifest.jsonl"),
    `${JSON.stringify({
      dataset: DATASET,
      source_url:
        options.url ?? `https://example.test/archive?n=${urlCounter++}`,
      status: "new",
      retrieved_at: options.retrievedAt ?? "2026-12-16T00:00:01.000Z",
      sha256,
      path,
      trading_dates: [options.date ?? SNAPSHOT],
    })}\n`,
  );
  return sha256;
}

const publish = (period: { from: string; to: string }) =>
  publishWeatherNormals({ bronzeDir, silverDir, date: SNAPSHOT, period });
const partitionPath = () =>
  join(silverDir, DATASET, `snapshot_date=${SNAPSHOT}`, "data.parquet");

async function rows(
  sql = "SELECT * FROM read_parquet($FILE) ORDER BY 1, 2, 3",
) {
  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run("SET TimeZone = 'UTC'");
    const reader = await connection.runAndReadAll(
      sql.replace("$FILE", `'${partitionPath()}'`),
    );
    return reader.getRowObjectsJson() as Array<Record<string, unknown>>;
  } finally {
    connection.closeSync();
  }
}

const JUNE_JULY = { from: "2020-06-29", to: "2020-07-02" };
const DEC_JAN = { from: "2019-12-30", to: "2020-01-02" };

test.each([
  ["NZST, last hour of June in NZ", "2020-06-30T12:00", JUNE_JULY, 6],
  ["NZST, first hour of July in NZ", "2020-06-30T13:00", JUNE_JULY, 7],
  ["NZDT, last hour of December in NZ", "2019-12-31T11:00", DEC_JAN, 12],
  ["NZDT, first hour of January in NZ", "2019-12-31T12:00", DEC_JAN, 1],
  [
    "source time at midnight UTC (UTC date is June)",
    "2020-07-01T00:00",
    JUNE_JULY,
    7,
  ],
])("%s: source time %s", async (_name, time, period, month) => {
  // One hour holds 240 °C and every other hour 0, so a day mean is 10 and the month mean is 5.
  // The response starts one UTC day before `from`, as the collector asks.
  const start = Temporal.PlainDate.from(period.from).subtract({ days: 1 });
  await archive(
    response(start.toString(), period.to, (_idx, t) => [
      t === time ? 240 : 0,
      0,
      0,
      0,
    ]),
  );
  const result = await publish(period);
  expect(result).toMatchObject({ status: "complete", rows: 18 });
  const byMonth = await rows(
    "SELECT month, any_value(temperature_2m_celsius) AS t, any_value(sample_days) AS days FROM read_parquet($FILE) WHERE point_id = 'wellington' GROUP BY month ORDER BY month",
  );
  expect(byMonth).toHaveLength(2);
  for (const row of byMonth)
    expect(row).toMatchObject({
      days: "2",
      t: Number(row.month) === month ? 5 : 0,
    });
});

test("the real #271 fixture: 9 rows for September, the returned cells, a mean of NZ-day means, and the same bytes twice", async () => {
  const places = JSON.parse(await readFile(FIXTURE, "utf8")) as Place[];
  const sha = await archive(places);
  const period = { from: "2026-09-26", to: "2026-09-27" };
  const result = await publish(period);
  expect(result).toMatchObject({ status: "complete", rows: 9 });
  if (result.status !== "complete") return;
  expect(result.path).toBe(partitionPath());
  const out = await rows();
  expect(out.map((r) => [r.point_id, r.month, r.sample_days])).toEqual(
    [...CELLS.map((c) => c[0])].sort().map((id) => [id, 9, "2"]),
  );
  for (const [id, lat, lon, elevation] of CELLS)
    expect(out.find((r) => r.point_id === id)).toMatchObject({
      cell_latitude: lat,
      cell_longitude: lon,
      elevation_metres: elevation,
      bronze_file_name: "archive",
      bronze_sha256: sha,
    });
  // The expected value, by plain JS: the NZ date of each hour start, a mean per day, then a
  // mean of the two days. 27 Sep has 23 hours, so a mean of hours would differ.
  const place = places[0] as Place;
  const days = new Map<string, number[]>();
  place.hourly.time.forEach((t, i) => {
    const start = Temporal.Instant.from(`${t}:00Z`).subtract({ hours: 1 });
    const day = start
      .toZonedDateTimeISO("Pacific/Auckland")
      .toPlainDate()
      .toString();
    days.set(day, [
      ...(days.get(day) ?? []),
      place.hourly.temperature_2m[i] as number,
    ]);
  });
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const expected = mean([
    mean(days.get("2026-09-26") as number[]),
    mean(days.get("2026-09-27") as number[]),
  ]);
  expect((days.get("2026-09-27") as number[]).length).toBe(23);
  expect(
    Number(out.find((r) => r.point_id === "auckland")?.temperature_2m_celsius),
  ).toBeCloseTo(expected, 9);

  const before = await readFile(result.path);
  await publish(period);
  expect(await readFile(result.path)).toEqual(before);
});

test("weekly rain: the mean of full 7-day windows, counted in sample_weeks, and null where none", async () => {
  // NZ 25 Jun to 3 Jul 2020: 6 days of June, then 3 days of July. Rain is the day number
  // (1 to 9) in the one hour whose start is NZ noon (UTC 00:00).
  const days = eachDate("2020-06-25", "2020-07-03");
  await archive(
    response("2020-06-24", "2020-07-03", (_idx, t) => {
      const i = days.findIndex((d) => `${d}T01:00` === t);
      return [0, 0, i + 1, 0]; // i = -1 gives 0
    }),
  );
  const result = await publish({ from: "2020-06-25", to: "2020-07-03" });
  expect(result).toMatchObject({ status: "complete", rows: 18 });
  const out = await rows(
    "SELECT month, sample_days, sample_weeks, precipitation_day_millimetres AS day, precipitation_week_millimetres AS week FROM read_parquet($FILE) WHERE point_id = 'wellington' ORDER BY month",
  );
  // Windows end on day 7, 8 and 9 (1 to 3 July): sums 28, 35 and 42.
  expect(out).toEqual([
    { month: 6, sample_days: "6", sample_weeks: "0", day: 3.5, week: null },
    { month: 7, sample_days: "3", sample_weeks: "3", day: 8, week: 35 },
  ]);
});

/**
 * One snapshot of two NZ days (30 June and 1 July 2020), as one or two files. File A ends at
 * UTC 30 June, so the first 11 source hours of 1 July (T 13:00 to 23:00 UTC) are in A.
 */
const TWO_DAYS = { from: "2020-06-30", to: "2020-07-01" };

test("files for different UTC ranges are joined, a newer record for one URL replaces the older, and the version is the newest record", async () => {
  const urlA = "https://example.test/archive?a";
  const urlB = "https://example.test/archive?b";
  const valueA =
    (v: number) =>
    (_i: number, _t: string): Values => [v, 0, 0, 0];
  await archive(response("2020-06-29", "2020-06-30", valueA(1)), { url: urlA });
  await archive(response("2020-07-01", "2020-07-01", valueA(5)), { url: urlB });
  const first = await publish(TWO_DAYS);
  expect(first).toMatchObject({ status: "complete", rows: 18 });
  expect(
    await rows(
      "SELECT month, temperature_2m_celsius AS t FROM read_parquet($FILE) WHERE point_id = 'wellington' ORDER BY month",
    ),
  ).toEqual([
    { month: 6, t: 1 },
    { month: 7, t: (11 * 1 + 13 * 5) / 24 },
  ]);

  // A later check of URL A stores new bytes. The old file for A must not count.
  const shaA2 = await archive(response("2020-06-29", "2020-06-30", valueA(2)), {
    url: urlA,
    retrievedAt: "2026-12-17T00:00:01.000Z",
  });
  expect(await publish(TWO_DAYS)).toMatchObject({ status: "complete" });
  expect(
    await rows(
      "SELECT month, temperature_2m_celsius AS t, bronze_sha256 AS sha FROM read_parquet($FILE) WHERE point_id = 'wellington' ORDER BY month",
    ),
  ).toEqual([
    { month: 6, t: 2, sha: shaA2 },
    { month: 7, t: (11 * 2 + 13 * 5) / 24, sha: shaA2 },
  ]);
});

/** Each case sets up bronze and names the text of the error that must say why. */
const invalidCases: Array<[string, () => Promise<void>, string]> = [
  [
    "a chunk is absent, so a point-day lacks hours",
    async () => {
      await archive(response("2020-06-29", "2020-06-30"));
    },
    "lack hours",
  ],
  [
    "the same hour is in two files",
    async () => {
      await archive(response("2020-06-29", "2020-07-01"));
      await archive(response("2020-07-01", "2020-07-01"));
    },
    "repeated times for a point",
  ],
  [
    "a value in the period is null",
    async () => {
      await archive(
        response("2020-06-29", "2020-07-01", (_i, t) =>
          t === "2020-06-30T05:00" ? null : [0, 0, 0, 0],
        ),
      );
    },
    "have a null value",
  ],
  [
    "a point has two cells across files",
    async () => {
      await archive(response("2020-06-29", "2020-06-30"));
      const other = response("2020-07-01", "2020-07-01");
      (other[2] as Place).latitude = -43.25;
      await archive(other);
    },
    "christchurch has more than one cell or elevation",
  ],
  [
    "a file has eight objects",
    async () => {
      await archive(response("2020-06-29", "2020-07-01").slice(0, 8));
    },
    "expected 9 objects",
  ],
];
test.each(invalidCases)(
  "%s: invalid, with its own error, and nothing is written",
  async (_name, setup, message) => {
    await setup();
    const result = await publish(TWO_DAYS);
    expect(result.status).toBe("invalid");
    if (result.status === "invalid")
      expect(result.errors.join("; ")).toContain(message);
    expect(existsSync(partitionPath())).toBe(false);
  },
);

test("with several files, an error names the bronze folder and file of the bad one", async () => {
  await archive(response("2020-06-29", "2020-06-30"));
  const bad = await archive(response("2020-07-01", "2020-07-01").slice(0, 8));
  const result = await publish(TWO_DAYS);
  expect(result.status).toBe("invalid");
  if (result.status === "invalid")
    expect(result.errors).toEqual([
      `${bad}/archive: expected 9 objects with location indexes 0 to 8 once each, got 8 objects and 8 distinct indexes`,
    ]);
});

test("a snapshot with no bronze file is missing", async () => {
  expect(await publish(TWO_DAYS)).toEqual({
    date: SNAPSHOT,
    status: "missing",
  });
});
