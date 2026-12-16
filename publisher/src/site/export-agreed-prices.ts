import type { DuckDBConnection } from "@duckdb/node-api";
import { goldPartitionPath } from "../gold/common.ts";
import {
  INPUTS as HEDGE_INPUTS,
  TABLES as HEDGE_TABLES,
} from "../gold/hedge-prices.ts";
import type { CompletenessView } from "../silver/completeness.ts";
import type { AgreedPricesSection, Island } from "./contract.ts";
import {
  type Section,
  sectionDatasets,
  sectionState,
} from "./export-common.ts";
import { numberOrNull, readStamp, roundOrNull, rowsOf } from "./gold-read.ts";

export const AGREED_PRICES_SECTION: Section = {
  name: "agreed_prices",
  sentinel: HEDGE_TABLES[0],
  inputs: HEDGE_INPUTS,
};

/**
 * The agreed contract price of each island for the month that holds the date (ADR-0034). A date
 * with no gold partition is `missing` with no islands, never zeros.
 */
export async function buildAgreedPrices(
  connection: DuckDBConnection,
  goldDir: string,
  date: string,
  completeness: CompletenessView,
): Promise<AgreedPricesSection> {
  const section = AGREED_PRICES_SECTION;
  const base = {
    silver_tables: ["hedge_disclosures"],
    gold_tables: [...HEDGE_TABLES],
    datasets: sectionDatasets(section),
    missing_periods: [],
  };
  const stamp = await readStamp(
    connection,
    goldPartitionPath(goldDir, section.sentinel, date),
  );
  if (!stamp)
    return {
      ...base,
      state: "missing",
      analysis_version: null,
      inputs_sha256: null,
      islands: [],
    };

  const rows = await rowsOf(
    connection,
    goldDir,
    HEDGE_TABLES[0],
    date,
    "island, zone_code, point_of_connection, strftime(delivery_month, '%Y-%m-%d') AS delivery_month, enough_trades, p10_price, p50_price, p90_price",
    "island",
  );
  return {
    ...base,
    state: sectionState(stamp, section, completeness, date),
    analysis_version: stamp.analysis_version,
    inputs_sha256: stamp.inputs_sha256,
    islands: rows.map((row) => ({
      island: String(row.island) as Island,
      zone_code: String(row.zone_code),
      point_of_connection: String(row.point_of_connection),
      delivery_month: String(row.delivery_month),
      enough_trades: row.enough_trades === true,
      p10_price: roundOrNull(numberOrNull(row.p10_price), 2),
      p50_price: roundOrNull(numberOrNull(row.p50_price), 2),
      p90_price: roundOrNull(numberOrNull(row.p90_price), 2),
    })),
  };
}
