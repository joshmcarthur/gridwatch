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
import { DATASET, publishWeatherHourly } from "./weather-hourly.ts";

interface Hourly {
  time: string[];
  temperature_2m: Array<number | null>;
  wind_speed_100m: Array<number | null>;
  precipitation: Array<number | null>;
  shortwave_radiation: Array<number | null>;
}
interface Place {
  location_id?: number;
  utc_offset_seconds: number;
  timezone: string;
  hourly_units: Record<string, string>;
  hourly: Hourly;
}

const FIXTURE = join(
  import.meta.dirname,
  "fixtures",
  "weather-hourly",
  "archive.json",
);
// The cell each point must carry: the returned cell of docs/sources.md section 12.3.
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

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gw-silver-"));
  bronzeDir = join(root, "bronze");
  silverDir = join(root, "silver");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const response = async () =>
  JSON.parse(await readFile(FIXTURE, "utf8")) as Place[];

/** Store a response in bronze the way the collector does. */
async function archive(
  places: Place[] | string,
  dates = ["2026-09-26", "2026-09-27"],
  retrievedAt = "2026-12-16T00:00:01.000Z",
) {
  const text = typeof places === "string" ? places : JSON.stringify(places);
  const sha256 = createHash("sha256").update(text).digest("hex");
  const path = `${DATASET}/${sha256}/archive`;
  await mkdir(join(bronzeDir, DATASET, sha256), { recursive: true });
  await writeFile(join(bronzeDir, path), text);
  await appendFile(
    join(bronzeDir, "manifest.jsonl"),
    `${JSON.stringify({ dataset: DATASET, status: "new", retrieved_at: retrievedAt, sha256, path, trading_dates: dates })}\n`,
  );
  return sha256;
}

const publish = (date: string) =>
  publishWeatherHourly({ bronzeDir, silverDir, date });
const partition = (date: string) =>
  join(silverDir, DATASET, `trading_date=${date}`, "data.parquet");

async function query(file: string, sql: string) {
  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run("SET TimeZone = 'UTC'");
    const reader = await connection.runAndReadAll(
      sql.replace("$FILE", `'${file}'`),
    );
    return reader.getRowObjectsJson();
  } finally {
    connection.closeSync();
  }
}
const SPAN_SQL = `SELECT count(*) AS rows, count(DISTINCT point_id) AS points,
  strftime(min(event_start_utc), '%Y-%m-%dT%H:%M:%SZ') AS first_start,
  strftime(max(event_start_utc), '%Y-%m-%dT%H:%M:%SZ') AS last_start,
  strftime(max(event_end_utc), '%Y-%m-%dT%H:%M:%SZ') AS last_end
  FROM read_parquet($FILE)`;

test("publishes a normal NZ day: 9 points x 24 UTC hours, hour-start times, provenance, and the returned cell of each point", async () => {
  const places = await response();
  const sha = await archive(places);
  const result = await publish("2026-09-26");
  expect(result).toMatchObject({ status: "complete", rows: 9 * 24 });
  if (result.status !== "complete") return;
  expect(result.path).toBe(partition("2026-09-26"));
  const [span] = await query(result.path, SPAN_SQL);
  expect(span).toEqual({
    rows: "216",
    points: "9",
    first_start: "2026-09-25T12:00:00Z",
    last_start: "2026-09-26T11:00:00Z",
    last_end: "2026-09-26T12:00:00Z",
  });
  const cells = await query(
    result.path,
    `SELECT point_id, any_value(cell_latitude) AS lat, any_value(cell_longitude) AS lon,
       any_value(elevation_metres) AS elevation
     FROM read_parquet($FILE) GROUP BY point_id`,
  );
  const byId = new Map(cells.map((c) => [c.point_id, c]));
  for (const [id, lat, lon, elevation] of CELLS)
    expect(byId.get(id), id).toEqual({ point_id: id, lat, lon, elevation });
  // The source time is the end of the hour. The row with start 12:00Z is the source 13:00.
  const [first] = await query(
    result.path,
    `SELECT temperature_2m_celsius AS t FROM read_parquet($FILE)
     WHERE point_id = 'auckland' AND event_start_utc = TIMESTAMPTZ '2026-09-25 12:00:00+00'`,
  );
  const auckland = places[0] as Place;
  expect(first?.t).toBe(
    auckland.hourly.temperature_2m[
      auckland.hourly.time.indexOf("2026-09-25T13:00")
    ],
  );
  const [meta] = await query(
    result.path,
    `SELECT any_value(bronze_file_name) AS file, any_value(bronze_sha256) AS sha,
       strftime(any_value(retrieved_at), '%Y-%m-%dT%H:%M:%SZ') AS retrieved
     FROM read_parquet($FILE)`,
  );
  expect(meta).toEqual({
    file: "archive",
    sha,
    retrieved: "2026-12-16T00:00:01Z",
  });
});

test("the DST-start day has 23 hours, not 24", async () => {
  await archive(await response());
  const result = await publish("2026-09-27");
  expect(result).toMatchObject({ status: "complete", rows: 9 * 23 });
  if (result.status !== "complete") return;
  const [span] = await query(result.path, SPAN_SQL);
  expect(span).toMatchObject({
    first_start: "2026-09-26T12:00:00Z",
    last_start: "2026-09-27T10:00:00Z",
    last_end: "2026-09-27T11:00:00Z",
  });
});

test("publishing the same day again gives identical bytes", async () => {
  await archive(await response());
  const first = await publish("2026-09-26");
  if (first.status !== "complete") throw new Error("expected complete");
  const before = await readFile(first.path);
  await publish("2026-09-26");
  expect(await readFile(first.path)).toEqual(before);
});

test("null values in two hours at one point are kept and the date is partial with four periods missing", async () => {
  const places = await response();
  const manawatu = places[3] as Place;
  for (const time of ["2026-09-26T00:00", "2026-09-26T05:00"])
    manawatu.hourly.wind_speed_100m[manawatu.hourly.time.indexOf(time)] = null;
  await archive(places);
  const result = await publish("2026-09-26");
  // Source time 00:00 is hour 12 of the NZ day (periods 23, 24). 05:00 is hour 17 (33, 34).
  expect(result).toMatchObject({
    status: "partial",
    rows: 216,
    missingPeriods: [23, 24, 33, 34],
  });
  if (result.status !== "partial") return;
  const [row] = await query(
    result.path,
    `SELECT count(*) FILTER (WHERE wind_speed_100m_kilometres_per_hour IS NULL) AS nulls
     FROM read_parquet($FILE)`,
  );
  expect(row).toEqual({ nulls: "2" });
});

test("a date with every value null at every point is missing and writes nothing", async () => {
  const places = await response();
  for (const place of places)
    for (const key of [
      "temperature_2m",
      "wind_speed_100m",
      "precipitation",
      "shortwave_radiation",
    ] as const)
      place.hourly[key] = place.hourly[key].map(() => null);
  await archive(places);
  expect(await publish("2026-09-26")).toEqual({
    date: "2026-09-26",
    status: "missing",
  });
  expect(existsSync(partition("2026-09-26"))).toBe(false);
});

test("a date with no bronze file is missing", async () => {
  expect(await publish("2026-09-26")).toEqual({
    date: "2026-09-26",
    status: "missing",
  });
});

/** Each change makes a response that silver must refuse. */
const invalidCases: Array<
  [string, (places: Place[]) => Place[] | string, string?]
> = [
  [
    "a UTC offset that is not 0",
    (p) => p.map((x, i) => (i === 0 ? { ...x, utc_offset_seconds: 3600 } : x)),
  ],
  [
    "a time zone that is not GMT",
    (p) =>
      p.map((x, i) => (i === 0 ? { ...x, timezone: "Pacific/Auckland" } : x)),
  ],
  [
    "a wrong unit",
    (p) =>
      p.map((x, i) =>
        i === 2
          ? { ...x, hourly_units: { ...x.hourly_units, temperature_2m: "°F" } }
          : x,
      ),
  ],
  ["eight objects in place of nine", (p) => p.slice(0, 8)],
  [
    "a repeated location_id",
    (p) => p.map((x, i) => (i === 2 ? { ...x, location_id: 1 } : x)),
  ],
  ["a date the response does not cover", (p) => p, "2026-09-28"],
  ["a file that is not JSON", () => "not json"],
  [
    "a null elevation",
    (p) =>
      p.map((x, i) => (i === 4 ? { ...(x as Place), elevation: null } : x)),
  ],
  [
    "a precipitation array one element shorter",
    (p) =>
      p.map((x, i) =>
        i === 1
          ? {
              ...x,
              hourly: {
                ...x.hourly,
                precipitation: x.hourly.precipitation.slice(1),
              },
            }
          : x,
      ),
  ],
  [
    "a time that does not parse",
    (p) =>
      p.map((x, i) =>
        i === 0
          ? {
              ...x,
              hourly: {
                ...x.hourly,
                time: x.hourly.time.map((t, j) =>
                  j === 30 ? "2026-09-25T25:00" : t,
                ),
              },
            }
          : x,
      ),
  ],
  [
    "a repeated time",
    (p) =>
      p.map((x, i) =>
        i === 0
          ? {
              ...x,
              hourly: {
                ...x.hourly,
                time: x.hourly.time.map((t, j, all) =>
                  j === 30 ? (all[29] as string) : t,
                ),
              },
            }
          : x,
      ),
  ],
  [
    "a value that is not a finite number",
    // JSON.stringify writes NaN as null, so edit the text.
    (p) =>
      JSON.stringify(p).replace(
        /"temperature_2m":\[-?[\d.]+/,
        '"temperature_2m":[NaN',
      ),
  ],
];
test.each(invalidCases)(
  "%s is invalid and writes nothing",
  async (_name, change, date = "2026-09-26") => {
    await archive(change(await response()), [date]);
    const result = await publish(date);
    expect(result.status).toBe("invalid");
    expect(existsSync(partition(date))).toBe(false);
  },
);

test("a newer bronze version replaces the partition, and an invalid newer version keeps the older one", async () => {
  const places = await response();
  await archive(places, ["2026-09-26"], "2026-12-16T00:00:01.000Z");
  await publish("2026-09-26");
  const newer = await response();
  const auckland = newer[0] as Place;
  auckland.hourly.temperature_2m = auckland.hourly.temperature_2m.map((t) =>
    t === null ? null : t + 100,
  );
  await archive(newer, ["2026-09-26"], "2026-12-17T00:00:01.000Z");
  expect(await publish("2026-09-26")).toMatchObject({ status: "complete" });
  const sql = `SELECT max(temperature_2m_celsius) AS t FROM read_parquet($FILE) WHERE point_id = 'auckland'`;
  const [warm] = await query(partition("2026-09-26"), sql);
  expect(Number(warm?.t)).toBeGreaterThan(100);

  const broken = await response();
  (broken[0] as Place).timezone = "Pacific/Auckland";
  await archive(broken, ["2026-09-26"], "2026-12-18T00:00:01.000Z");
  expect((await publish("2026-09-26")).status).toBe("invalid");
  const [kept] = await query(partition("2026-09-26"), sql);
  expect(kept).toEqual(warm);
});
