import { existsSync } from "node:fs";
import { DuckDBInstance } from "@duckdb/node-api";
import { lit, type PublishResult } from "../silver/common.ts";
import {
  type GoldInput,
  type GoldPublishOptions,
  goldDataset,
  goldPartitionPath,
  goldStamp,
  type Island,
  inputFingerprint,
  inputStatusesComplete,
  snapshotDate,
  writeGoldTables,
} from "./common.ts";
import { REFERENCE_NODES } from "./prices.ts";

/**
 * Bump by hand when the logic of any table in this file changes, and when `LOOKBACK_DAYS` or
 * `MIN_TRADES` change. The runner then rebuilds every date (ADR-0011).
 */
export const ANALYSIS_VERSION = 1;

export const TABLES = ["hedge_price_by_island_month"] as const;

/**
 * Only trades made in the 90 days before the month began count. With no lower limit, old trades
 * dominate and the spread measures when people traded, not how much they disagreed (NI September
 * 2026: P50 $194/MWh without a limit, $72 with one). docs/sources.md 3.8 has the other rules.
 */
export const LOOKBACK_DAYS = 90;
/** Below this many trades the percentiles are null and `enough_trades` is false. */
export const MIN_TRADES = 30;

const nodeOf = (priceRegion: string) => {
  const node = REFERENCE_NODES.find((n) => n.priceRegion === priceRegion);
  if (!node) throw new Error(`no reference node for ${priceRegion}`);
  return node.pointOfConnection;
};

/**
 * The hedge zone of each island, and the reference node that the price is compared with. Other
 * zones (`CNI`, `LNI`, `USI`) are left out.
 */
export const HEDGE_ZONES: ReadonlyArray<{
  island: Island;
  zoneCode: string;
  pointOfConnection: string;
}> = [
  {
    island: "NI",
    zoneCode: "UNI",
    pointOfConnection: nodeOf("upper_north_island"),
  },
  {
    island: "SI",
    zoneCode: "LSI",
    pointOfConnection: nodeOf("south_island"),
  },
];

const PRICES: GoldInput = {
  table: "price_daily_summary",
  layer: "gold",
  versionColumn: "inputs_sha256",
  completenessDataset: null,
};
const HEDGES: GoldInput = {
  table: "hedge_disclosures",
  layer: "silver",
  versionColumn: "bronze_sha256",
  completenessDataset: null,
  partitionKey: "snapshot_date",
};
/** The first input sets the dates: every date that has a daily price summary. */
export const INPUTS: GoldInput[] = [PRICES, HEDGES];

/**
 * Publish `hedge_price_by_island_month` for one trading date: two rows, NI and SI,
 * each for the month that holds the date.
 *
 * A trade counts when it is a flat contract for differences (`CfD`, all trading periods, not
 * `Deleted`) with a time-weighted price, in the island's zone (`UNI` or `LSI`), made on or
 * after `month start - LOOKBACK_DAYS` and before the month began, and it covers the month: a
 * contract for exactly that month, or for the calendar quarter that holds it. Both effective
 * dates are inclusive. A trade is one source row. Nothing is removed as a duplicate.
 *
 * `trade_count` and `megawatt_hours` are always written. `megawatt_hours` is the month's share
 * of each trade's `calculated_megawatt_hours`, never `submitted_megawatt_hours`. With fewer than
 * `MIN_TRADES` trades, `enough_trades` is false and P10, P50 and P90 are null: "missing" is
 * never a number. The percentiles are `quantile_cont` over trades, one vote each.
 *
 * The snapshot is the newest `hedge_disclosures` snapshot on or before the date, or the first
 * one for an earlier date. `snapshot_date` says which. `inputs_complete` is true whenever a row
 * is written, because neither input has a completeness row.
 *
 * Missing (nothing written): no `price_daily_summary` partition for the date, or no snapshot.
 * Repeatable: no `processed_at`. A total `ORDER BY` and one thread make the same inputs give
 * the same bytes.
 */
export async function publishHedgePrices(
  options: GoldPublishOptions,
): Promise<PublishResult> {
  const { silverDir, goldDir, completeness, date } = options;
  const day = Temporal.PlainDate.from(date); // also rejects a malformed date
  // `snapshotDate` takes any snapshot folder that holds a `data.parquet`. The fingerprint skips a
  // snapshot with no `bronze_sha256`. Silver always writes it, so the two agree on real data.
  const snapshot = snapshotDate(silverDir, HEDGES.table, date);
  if (
    snapshot === undefined ||
    !existsSync(goldPartitionPath(goldDir, PRICES.table, date))
  )
    return { date, status: "missing" };

  const monthStart = day.with({ day: 1 });
  const monthEnd = monthStart.add({ months: 1 }).subtract({ days: 1 });
  const quarterStart = monthStart.with({
    month: 3 * Math.floor((monthStart.month - 1) / 3) + 1,
  });
  const quarterEnd = quarterStart.add({ months: 3 }).subtract({ days: 1 });
  const lookbackStart = monthStart.subtract({ days: LOOKBACK_DAYS });
  const snapshotPath = `${silverDir}/${HEDGES.table}/snapshot_date=${snapshot}/data.parquet`;
  const d = (value: Temporal.PlainDate) => `DATE ${lit(value.toString())}`;

  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run("SET TimeZone = 'UTC'");
    await connection.run("SET threads = 1");
    const inputsSha256 = await inputFingerprint(
      silverDir,
      goldDir,
      ANALYSIS_VERSION,
      INPUTS,
      completeness,
      date,
    );
    const zones = HEDGE_ZONES.map(
      (z) =>
        `(${lit(z.island)}, ${lit(z.zoneCode)}, ${lit(z.pointOfConnection)})`,
    ).join(", ");
    await connection.run(
      `CREATE TEMP TABLE zones AS
       SELECT * FROM (VALUES ${zones}) z(island, zone_code, point_of_connection)`,
    );
    await connection.run(
      `CREATE TEMP TABLE trades AS
       SELECT z.island,
         h.time_weighted_dollars_per_megawatt_hour AS price,
         h.calculated_megawatt_hours * ${monthStart.daysInMonth}
           / (h.effective_end_date - h.effective_start_date + 1) AS mwh
       FROM read_parquet(${lit(snapshotPath)}) h
       JOIN zones z ON z.zone_code = h.zone_code
       WHERE h.instrument_code = 'CfD'
         AND h.for_all_trading_periods
         AND h.contract_status <> 'Deleted'
         AND h.time_weighted_dollars_per_megawatt_hour IS NOT NULL
         AND h.trade_date >= ${d(lookbackStart)} AND h.trade_date < ${d(monthStart)}
         AND ((h.effective_start_date = ${d(monthStart)} AND h.effective_end_date = ${d(monthEnd)})
           OR (h.effective_start_date = ${d(quarterStart)} AND h.effective_end_date = ${d(quarterEnd)}))`,
    );

    const stamp = goldStamp(
      ANALYSIS_VERSION,
      inputsSha256,
      String(inputStatusesComplete(completeness, INPUTS, date)),
    );
    const enough = `count(t.price) >= ${MIN_TRADES}`;
    const percentile = (q: number) =>
      `CASE WHEN ${enough} THEN quantile_cont(t.price, ${q}) END`;
    await writeGoldTables(
      connection,
      [
        [
          TABLES[0],
          `SELECT DATE ${lit(date)} AS trading_date, z.island, z.zone_code,
             z.point_of_connection,
             ${d(monthStart)} AS delivery_month,
             DATE ${lit(snapshot)} AS snapshot_date,
             count(t.price)::INTEGER AS trade_count,
             sum(t.mwh) AS megawatt_hours,
             (${enough})::BOOLEAN AS enough_trades,
             ${percentile(0.1)} AS p10_price,
             ${percentile(0.5)} AS p50_price,
             ${percentile(0.9)} AS p90_price,
             ${stamp}
           FROM zones z LEFT JOIN trades t ON t.island = z.island
           GROUP BY z.island, z.zone_code, z.point_of_connection
           ORDER BY z.island`,
        ],
      ],
      goldDir,
      date,
    );
    const path = goldPartitionPath(goldDir, TABLES[0], date);
    return { date, status: "complete", rows: HEDGE_ZONES.length, path };
  } finally {
    connection.closeSync();
  }
}

export const hedgePrices = goldDataset({
  id: "gold_hedge_prices",
  tables: TABLES,
  inputs: INPUTS,
  analysisVersion: ANALYSIS_VERSION,
  publish: publishHedgePrices,
});
