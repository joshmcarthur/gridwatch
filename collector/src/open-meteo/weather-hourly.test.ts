import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { WEATHER_POINTS } from "../../../publisher/src/weather-points.ts";
import { readManifest } from "../archive.ts";
import { collectWeatherHourly, DATASET, weatherUrl } from "./weather-hourly.ts";

let server: Server;
let baseUrl: string;
let bronzeDir: string;
/** Query strings of the requests the server saw. */
let seen: URLSearchParams[];
/** Requests whose `start_date` is in this set answer HTTP 400. */
let refused: Set<string>;

beforeEach(async () => {
  bronzeDir = await mkdtemp(join(tmpdir(), "gw-weather-"));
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

test("the URL pins era5 and GMT, asks for the four variables, and lists the nine points in order from the day before", () => {
  const url = new URL(weatherUrl({ from: "2026-09-26", to: "2026-09-27" }));
  expect(url.origin + url.pathname).toBe(
    "https://archive-api.open-meteo.com/v1/archive",
  );
  const q = url.searchParams;
  expect(q.get("models")).toBe("era5");
  expect(q.get("timezone")).toBe("GMT");
  expect(q.get("hourly")).toBe(
    "temperature_2m,wind_speed_100m,precipitation,shortwave_radiation",
  );
  expect(q.get("latitude")).toBe(WEATHER_POINTS.map((p) => p.latitude).join());
  expect(q.get("longitude")).toBe(
    WEATHER_POINTS.map((p) => p.longitude).join(),
  );
  expect(WEATHER_POINTS).toHaveLength(9);
  expect(q.get("start_date")).toBe("2026-09-25");
  expect(q.get("end_date")).toBe("2026-09-27");
  expect(url.href).not.toContain("Pacific");
  expect(url.href).not.toContain("best_match");
});

test("a 14-day range makes one request and the manifest lists those 14 dates only", async () => {
  const result = await collectWeatherHourly({
    bronzeDir,
    baseUrl,
    from: "2026-12-02",
    to: "2026-12-15",
  });
  expect(seen).toHaveLength(1);
  expect(seen[0]?.get("start_date")).toBe("2026-12-01");
  expect(seen[0]?.get("end_date")).toBe("2026-12-15");
  const [record] = result.records;
  expect(record?.trading_dates).toHaveLength(14);
  expect(record?.trading_dates[0]).toBe("2026-12-02");
  expect(record?.trading_dates[13]).toBe("2026-12-15");
  expect((await readManifest(bronzeDir)).map((r) => r.dataset)).toEqual([
    DATASET,
  ]);
});

test("a 12-month range is split into calls of at most 31 dates with no gap or overlap", async () => {
  const result = await collectWeatherHourly({
    bronzeDir,
    baseUrl,
    from: "2025-12-16",
    to: "2026-12-15",
  });
  expect(result.failed).toEqual([]);
  expect(seen.length).toBeGreaterThanOrEqual(12);
  expect(seen.length).toBeLessThanOrEqual(13);
  const dates = result.records.flatMap((r) => r.trading_dates);
  expect(dates).toHaveLength(365);
  expect(new Set(dates).size).toBe(365);
  expect(dates).toEqual([...dates].sort());
  for (const r of result.records)
    expect(r.trading_dates.length).toBeLessThanOrEqual(31);
});

test("a chunk that gets HTTP 400 goes into failed and the next chunk still runs", async () => {
  refused.add("2026-01-31"); // the second chunk starts on 1 Feb, so its UTC start is 31 Jan
  const result = await collectWeatherHourly({
    bronzeDir,
    baseUrl,
    from: "2026-01-01",
    to: "2026-03-15",
  });
  expect(result.failed).toEqual([
    { date: "2026-02-01..2026-03-03", error: "HTTP 400" },
  ]);
  expect(result.records).toHaveLength(2);
});
