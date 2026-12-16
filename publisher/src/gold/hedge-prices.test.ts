import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { afterEach, beforeEach, expect, test } from "vitest";
import { runPublish } from "../runner.ts";
import {
  DATASET,
  publishHedgeDisclosures,
} from "../silver/hedge-disclosures.ts";
import { goldPartitionPath } from "./common.ts";
import { completenessView } from "./fixtures/completeness.ts";
import { writeParquet } from "./fixtures/parquet.ts";
import {
  HEDGE_ZONES,
  hedgePrices,
  publishHedgePrices,
  TABLES,
} from "./hedge-prices.ts";

// November 2026 is the month of every test date. Its calendar quarter is Oct to Dec, which
// does not start on the first day of November. Its 90-day window starts on 2026-08-03.
const DATE = "2026-11-10";
let root: string;
let bronzeDir: string;
let silverDir: string;
let goldDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gw-gold-hedge-"));
  bronzeDir = join(root, "bronze");
  silverDir = join(root, "silver");
  goldDir = join(root, "gold");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const COLUMNS = {
  snapshot_date: "DATE",
  trade_date: "DATE",
  hedge_contract_id: "VARCHAR",
  contract_component: "VARCHAR",
  instrument_code: "VARCHAR",
  contract_status: "VARCHAR",
  effective_start_date: "DATE",
  effective_end_date: "DATE",
  for_all_trading_periods: "BOOLEAN",
  zone_code: "VARCHAR",
  island: "VARCHAR",
  submitted_megawatt_hours: "DOUBLE",
  calculated_megawatt_hours: "DOUBLE",
  time_weighted_dollars_per_megawatt_hour: "DOUBLE",
  load_weighted_dollars_per_megawatt_hour: "DOUBLE",
  bronze_sha256: "VARCHAR",
};

interface Trade {
  id?: string;
  component?: string;
  instrument?: string;
  status?: string;
  tradeDate?: string;
  start?: string | null;
  end?: string | null;
  allPeriods?: boolean;
  zone?: string;
  submitted?: number | null;
  calculated?: number | null;
  price?: number | null;
}

/** A monthly November 2026 flat CfD in the upper north island, unless `trade` says otherwise. */
const row = (snapshot: string, sha: string, trade: Trade, n: number) => ({
  snapshot_date: snapshot,
  trade_date: trade.tradeDate ?? "2026-10-15",
  hedge_contract_id: trade.id ?? `c${n}`,
  contract_component: trade.component ?? "1",
  instrument_code: trade.instrument ?? "CfD",
  contract_status: trade.status ?? "Not disputed",
  effective_start_date: trade.start === undefined ? "2026-11-01" : trade.start,
  effective_end_date: trade.end === undefined ? "2026-11-30" : trade.end,
  for_all_trading_periods: trade.allPeriods ?? true,
  zone_code: trade.zone ?? "UNI",
  island: (trade.zone ?? "UNI") === "LSI" ? "SI" : "NI",
  submitted_megawatt_hours:
    trade.submitted === undefined ? 100 : trade.submitted,
  calculated_megawatt_hours:
    trade.calculated === undefined ? 100 : trade.calculated,
  time_weighted_dollars_per_megawatt_hour:
    trade.price === undefined ? 50 : trade.price,
  load_weighted_dollars_per_megawatt_hour: 999,
  bronze_sha256: sha,
});

async function writeSnapshot(snapshot: string, trades: Trade[], sha = "sha-a") {
  await writeParquet(
    join(
      silverDir,
      "hedge_disclosures",
      `snapshot_date=${snapshot}`,
      "data.parquet",
    ),
    COLUMNS,
    trades.map((trade, i) => row(snapshot, sha, trade, i)),
  );
}

/** A one-row stub of gold `price_daily_summary`, the input that sets the dates. */
async function writePrices(date = DATE, sha = "prices-a") {
  const path = goldPartitionPath(goldDir, "price_daily_summary", date);
  await mkdir(dirname(path), { recursive: true });
  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run(
      `COPY (SELECT '${sha}' AS inputs_sha256) TO '${path}' (FORMAT parquet)`,
    );
  } finally {
    connection.closeSync();
  }
}

type Out = Record<string, string | number | boolean | null>;

async function rows(date = DATE): Promise<Out[]> {
  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run("SET TimeZone = 'UTC'");
    return (
      await connection.runAndReadAll(
        `SELECT * REPLACE (trading_date::VARCHAR AS trading_date,
                           delivery_month::VARCHAR AS delivery_month,
                           snapshot_date::VARCHAR AS snapshot_date)
         FROM read_parquet('${goldPartitionPath(goldDir, TABLES[0], date)}')`,
      )
    ).getRowObjectsJson() as Out[];
  } finally {
    connection.closeSync();
  }
}

const publish = (date = DATE) =>
  publishHedgePrices({
    silverDir,
    goldDir,
    completeness: completenessView(),
    date,
  });

async function island(name: string, date = DATE) {
  const found = (await rows(date)).find((r) => r.island === name);
  if (!found) throw new Error(`no ${name} row`);
  return found;
}

const many = (count: number, trade: (i: number) => Trade): Trade[] =>
  Array.from({ length: count }, (_, i) => trade(i));

/** 29 monthly trades at $1 to $29 and one quarterly trade at $100. */
const thirty = (): Trade[] => [
  ...many(29, (i) => ({ price: i + 1 })),
  { price: 100, start: "2026-10-01", end: "2026-12-31" },
];

// Catches: dropping the quarter, a quarter that is not Jan, Apr, Jul or Oct, and a wrong
// percentile method. By hand, the 30 sorted prices are 1..29 and 100. quantile_cont is linear:
// P10 at position 2.9 is 3 + 0.9 * 1 = 3.9. P50 at 14.5 is 15.5. P90 at 26.1 is 27.1.
test("a monthly and a quarterly contract both count, and the percentiles are linear over trades", async () => {
  await writeSnapshot("2026-11-01", thirty());
  await writePrices();
  expect(await publish()).toMatchObject({ status: "complete", rows: 2 });
  const ni = await island("NI");
  expect(ni).toMatchObject({
    trading_date: DATE,
    zone_code: "UNI",
    point_of_connection: "OTA2201",
    delivery_month: "2026-11-01",
    snapshot_date: "2026-11-01",
    trade_count: 30,
    enough_trades: true,
    analysis_version: 1,
    inputs_complete: true,
  });
  expect(Number(ni.p10_price)).toBeCloseTo(3.9, 9);
  expect(Number(ni.p50_price)).toBeCloseTo(15.5, 9);
  expect(Number(ni.p90_price)).toBeCloseTo(27.1, 9);
  expect(Number(ni.megawatt_hours)).toBeCloseTo(29 * 100 + (100 * 30) / 92, 6);
});

// Catches: counting a Deleted trade (it would shift all three percentiles).
test("a Deleted trade is not counted", async () => {
  await writeSnapshot("2026-11-01", [
    ...thirty(),
    { price: 5000, status: "Deleted" },
  ]);
  await writePrices();
  await publish();
  const ni = await island("NI");
  expect(ni.trade_count).toBe(30);
  expect(Number(ni.p50_price)).toBeCloseTo(15.5, 9);
  expect(Number(ni.p90_price)).toBeCloseTo(27.1, 9);
});

// Catches: a number shown below the minimum, and an off-by-one at the limit.
test("29 trades give no percentiles and 30 give numbers, for each island on its own", async () => {
  await writeSnapshot("2026-11-01", [
    ...many(30, () => ({ price: 40 })),
    ...many(29, () => ({ price: 60, zone: "LSI" })),
  ]);
  await writePrices();
  await publish();
  expect(await island("NI")).toMatchObject({
    trade_count: 30,
    enough_trades: true,
    p10_price: 40,
    p50_price: 40,
    p90_price: 40,
  });
  expect(await island("SI")).toMatchObject({
    zone_code: "LSI",
    point_of_connection: "BEN2201",
    trade_count: 29,
    enough_trades: false,
    p10_price: null,
    p50_price: null,
    p90_price: null,
  });
  expect(Number((await island("SI")).megawatt_hours)).toBe(2900);
});

// Catches: a wrong edge of the time rule. The window is 2026-08-03 to 2026-10-31.
test("only trades made from 90 days before the month to the day before it count", async () => {
  await writeSnapshot("2026-11-12", [
    { tradeDate: "2026-08-02" },
    { tradeDate: "2026-08-03" },
    { tradeDate: "2026-10-31" },
    { tradeDate: "2026-11-01" },
    { tradeDate: "2026-11-05" },
  ]);
  await writePrices();
  await publish();
  expect((await island("NI")).trade_count).toBe(2);
});

// Catches: a missing instrument, place, shape or price filter.
test("peak-only, FPVV, other zones, other contract shapes and unpriced rows are left out", async () => {
  await writeSnapshot("2026-11-01", [
    { price: 70 },
    { allPeriods: false },
    { instrument: "FPVV" },
    { zone: "CNI" },
    { start: "2026-01-01", end: "2026-12-31" },
    { start: "2026-11-01", end: "2027-01-31" },
    { start: "2026-09-01", end: "2026-11-30" },
    { start: "2026-11-01", end: "2026-11-29" },
    { start: null, end: null },
    { price: null },
  ]);
  await writePrices();
  await publish();
  expect((await island("NI")).trade_count).toBe(1);
  expect((await island("SI")).trade_count).toBe(0);
});

// Catches: summing submitted_megawatt_hours, which repeats on every component. The two
// components below add 9 + 9 = 18 MWh. The quarter adds 92 * 30 / 92 = 30.
test("MWh is the month's share of calculated MWh, once for each component", async () => {
  await writeSnapshot("2026-11-01", [
    { calculated: 10, submitted: 10 },
    { calculated: 92, submitted: 92, start: "2026-10-01", end: "2026-12-31" },
    { id: "two", component: "1", calculated: 9, submitted: 18 },
    { id: "two", component: "2", calculated: 9, submitted: 18 },
    { zone: "LSI", calculated: null },
  ]);
  await writePrices();
  await publish();
  const ni = await island("NI");
  expect(ni.trade_count).toBe(4);
  expect(Number(ni.megawatt_hours)).toBeCloseTo(10 + 30 + 18, 9);
  expect(await island("SI")).toMatchObject({
    trade_count: 1,
    megawatt_hours: null,
  });
});

// Catches: dropping an island with no trades, which a chart would then show as a gap.
test("an island with no trades still has a row with a zero count and null prices", async () => {
  await writeSnapshot("2026-11-01", [{ price: 40 }]);
  await writePrices();
  await publish();
  expect((await rows()).map((r) => r.island)).toEqual(["NI", "SI"]);
  expect(await island("SI")).toMatchObject({
    trade_count: 0,
    megawatt_hours: null,
    enough_trades: false,
    p50_price: null,
  });
});

// Catches: dates that come from the snapshots, and a write with no price summary.
test("a date with no price_daily_summary is not wanted and nothing is written", async () => {
  await writeSnapshot("2026-11-01", [{ price: 40 }]);
  await writePrices("2026-11-10");
  const wanted = await hedgePrices.wantedVersions?.(
    silverDir,
    completenessView(),
    goldDir,
  );
  expect([...(wanted?.keys() ?? [])]).toEqual(["2026-11-10"]);
  expect(await publish("2026-11-11")).toEqual({
    date: "2026-11-11",
    status: "missing",
  });
  await expect(
    readFile(goldPartitionPath(goldDir, TABLES[0], "2026-11-11")),
  ).rejects.toThrow();
});

// Catches: a date before the first snapshot that has nothing to read, and no snapshot at all.
test("a date before the first snapshot reads the first snapshot, and no snapshot is missing", async () => {
  await writePrices();
  expect(await publish()).toMatchObject({ status: "missing" });
  await writeSnapshot("2026-12-16", [{ price: 40 }]);
  expect(await publish()).toMatchObject({ status: "complete" });
  expect((await island("NI")).snapshot_date).toBe("2026-12-16");
});

// Catches: sums that change with the thread count, and a fingerprint that drifts (ADR-0011 step
// 5). A snapshot after the date does not rebuild it. One on or before it does.
test("a rerun gives the same bytes, and only a snapshot that the date reads rebuilds it", async () => {
  await writeSnapshot("2026-11-01", thirty());
  await writePrices();
  const run = () =>
    runPublish({
      bronzeDir,
      silverDir,
      goldDir,
      only: ["gold_hedge_prices"],
    }).then((x) => x[0]);
  expect(await run()).toMatchObject({ published: 1, upToDate: 0, failed: [] });
  const path = goldPartitionPath(goldDir, TABLES[0], DATE);
  const bytes = await readFile(path);
  await publish();
  expect((await readFile(path)).equals(bytes)).toBe(true);
  expect(await run()).toMatchObject({ published: 0, upToDate: 1 });

  await writeSnapshot("2026-11-12", thirty(), "sha-b");
  expect(await run()).toMatchObject({ published: 0, upToDate: 1 });
  await writeSnapshot("2026-11-05", thirty(), "sha-c");
  expect(await run()).toMatchObject({ published: 1, upToDate: 0 });
  expect((await island("NI")).snapshot_date).toBe("2026-11-05");
});

// Catches: a silver column that gold reads under another name. The real fixture has no flat UNI or
// LSI CfD for December 2026, or for its quarter, traded in the 90 days before December, so both
// islands have a row with no trades.
test("gold reads the silver snapshot of the real fixture file", async () => {
  const csv = await readFile(
    join(
      import.meta.dirname,
      "../silver/fixtures/hedge-disclosures/Hedge-disclosures.csv",
    ),
    "utf8",
  );
  const sha256 = createHash("sha256").update(csv).digest("hex");
  const path = `${DATASET}/${sha256}/Hedge-disclosures.csv`;
  await mkdir(join(bronzeDir, DATASET, sha256), { recursive: true });
  await writeFile(join(bronzeDir, path), csv);
  await appendFile(
    join(bronzeDir, "manifest.jsonl"),
    `${JSON.stringify({
      dataset: DATASET,
      status: "new",
      checked_at: "2026-12-16T00:00:00.000Z",
      retrieved_at: "2026-12-16T00:00:01.000Z",
      sha256,
      path,
      trading_dates: ["2026-12-16"],
    })}\n`,
  );
  expect(
    await publishHedgeDisclosures({ bronzeDir, silverDir, date: "2026-12-16" }),
  ).toMatchObject({ status: "complete" });
  await writePrices("2026-12-15");
  expect(await publish("2026-12-15")).toMatchObject({ status: "complete" });
  const si = await island("SI", "2026-12-15");
  expect(si).toMatchObject({
    delivery_month: "2026-12-01",
    snapshot_date: "2026-12-16",
    trade_count: 0,
    enough_trades: false,
  });
  expect((await island("NI", "2026-12-15")).trade_count).toBe(0);
  expect(HEDGE_ZONES.map((z) => z.zoneCode)).toEqual(["UNI", "LSI"]);
});
