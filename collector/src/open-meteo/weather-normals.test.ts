import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  WEATHER_NORMALS_PERIOD,
  WEATHER_POINTS,
  WEATHER_POINTS_DATE,
} from "../../../publisher/src/weather-points.ts";
import { readManifest } from "../archive.ts";
import { weatherUrl } from "./weather-hourly.ts";
import { collectWeatherNormals, DATASET } from "./weather-normals.ts";

let server: Server;
let baseUrl: string;
let bronzeDir: string;
/** Query strings of the requests the server saw. */
let seen: URLSearchParams[];
/** Requests whose `start_date` is in this set answer HTTP 400. */
let refused: Set<string>;

beforeEach(async () => {
  bronzeDir = await mkdtemp(join(tmpdir(), "gw-normals-"));
  seen = [];
  refused = new Set();
  server = createServer((req, res) => {
    const query = new URL(req.url ?? "/", "http://localhost").searchParams;
    seen.push(query);
    if (refused.has(query.get("start_date") ?? "")) res.writeHead(400).end();
    else res.writeHead(200).end(`body ${req.url}`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await rm(bronzeDir, { recursive: true, force: true });
});

test("a run makes 30 requests whose UTC days meet, from 1990-12-31 to 2020-12-31, each the same URL as the hourly collector builds", async () => {
  const result = await collectWeatherNormals({ bronzeDir, baseUrl });
  expect(result.failed).toEqual([]);
  expect(seen).toHaveLength(30);
  expect(seen[0]?.get("start_date")).toBe("1990-12-31");
  for (let i = 1; i < seen.length; i++) {
    const previousEnd = seen[i - 1]?.get("end_date") as string;
    expect(seen[i]?.get("start_date")).toBe(
      Temporal.PlainDate.from(previousEnd).add({ days: 1 }).toString(),
    );
  }
  expect(seen.at(-1)?.get("end_date")).toBe(WEATHER_NORMALS_PERIOD.to);
  expect(result.records[0]?.source_url).toBe(
    weatherUrl({ from: "1991-01-01", to: "1991-12-31" }, baseUrl),
  );
  expect(result.records[1]?.source_url).toBe(
    weatherUrl({ from: "1992-01-02", to: "1992-12-31" }, baseUrl),
  );
  const q = seen[0] as URLSearchParams;
  expect(q.get("models")).toBe("era5");
  expect(q.get("timezone")).toBe("GMT");
  expect(q.get("latitude")).toBe(WEATHER_POINTS.map((p) => p.latitude).join());
});

test("every record lists only the snapshot date, a second run makes no request, and a failed chunk is fetched on the next run", async () => {
  refused.add("2000-01-01");
  const first = await collectWeatherNormals({ bronzeDir, baseUrl });
  expect(first.failed).toHaveLength(1);
  expect(first.failed[0]?.error).toBe("HTTP 400");
  expect(first.records).toHaveLength(29);
  for (const r of await readManifest(bronzeDir)) {
    expect(r.dataset).toBe(DATASET);
    expect(r.trading_dates).toEqual([WEATHER_POINTS_DATE]);
  }

  refused.clear();
  seen = [];
  const second = await collectWeatherNormals({ bronzeDir, baseUrl });
  expect(second.failed).toEqual([]);
  expect(seen.map((q) => q.get("start_date"))).toEqual(["2000-01-01"]);

  seen = [];
  const third = await collectWeatherNormals({ bronzeDir, baseUrl });
  expect(third.records).toEqual([]);
  expect(seen).toEqual([]);
});

test("the nine points and the snapshot date change together: a point change needs a new WEATHER_POINTS_DATE", () => {
  // If this fails, you changed a point. Change WEATHER_POINTS_DATE to the date the new list
  // takes effect, then update this list (ADR-0034). Without a new date, one snapshot would
  // hold the files of two point lists and be invalid on every cycle.
  expect([
    WEATHER_POINTS_DATE,
    ...WEATHER_POINTS.map((p) => `${p.id} ${p.latitude} ${p.longitude}`),
  ]).toEqual([
    "2026-12-16",
    "auckland -36.85 174.76",
    "wellington -41.29 174.78",
    "christchurch -43.53 172.64",
    "manawatu -40.33 175.8",
    "makara -41.26 174.62",
    "southland -46.1 169.05",
    "pukaki -43.8 170.05",
    "taupo -38.95 176",
    "waikato -37.55 175.45",
  ]);
});
