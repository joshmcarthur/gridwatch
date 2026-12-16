import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  findBronze,
  lit,
  type PublishResult,
  writeParquetAtomically,
} from "./common.ts";

export const DATASET = "hedge_disclosures";

/** Source column, silver column. Text as published, with blank as null. `N/A` is kept. */
const TEXT = [
  ["HedgeContractID", "hedge_contract_id"],
  ["ContractComponent", "contract_component"],
  ["InstrumentCode", "instrument_code"],
  ["Instrument", "instrument"],
  ["OptionTypeCode", "option_type_code"],
  ["OptionType", "option_type"],
  ["ContractStatus", "contract_status"],
  ["EnergyTypeCode", "energy_type_code"],
  ["VolumeTypeCode", "volume_type_code"],
  ["FuelCode", "fuel_code"],
  ["Fuel", "fuel"],
  ["TechnologyCode", "technology_code"],
  ["Technology", "technology"],
  ["ZoneCode", "zone_code"],
  ["Zone", "zone"],
  ["IslandCode", "island"],
] as const;

/** Y/N source flags. Each becomes a nullable boolean. */
const FLAGS = [
  ["OptionSwaptionFlag", "option_swaption"],
  ["DemandResponseFlag", "demand_response"],
  ["AdjustmentClauseFlag", "adjustment_clause"],
  ["ForceMajeureClauseFlag", "force_majeure_clause"],
  ["SuspensionClauseFlag", "suspension_clause"],
  ["SpecialCreditClauseFlag", "special_credit_clause"],
  ["OtherClausesFlag", "other_clauses"],
  ["ISDAScheduleUsedFlag", "isda_schedule_used"],
  ["ForAllTradingPeriodsFlag", "for_all_trading_periods"],
] as const;

const NUMBERS = [
  ["SubmittedMegawattHours", "submitted_megawatt_hours"],
  ["CalculatedMegawattHours", "calculated_megawatt_hours"],
  [
    "TimeWeightedDollarsPerMegawattHour",
    "time_weighted_dollars_per_megawatt_hour",
  ],
  [
    "LoadWeightedDollarsPerMegawattHour",
    "load_weighted_dollars_per_megawatt_hour",
  ],
  ["PremiumDollars", "premium_dollars"],
] as const;

const DATES = [
  ["TradingDate", "trade_date"],
  ["EffectiveStartDate", "effective_start_date"],
  ["EffectiveEndDate", "effective_end_date"],
] as const;

/**
 * Publish silver Parquet for one snapshot date:
 * `<silverDir>/hedge_disclosures/snapshot_date=<date>/data.parquet`.
 *
 * One row per `(hedge_contract_id, contract_component)`: a hedge contract and one of its
 * components. Every source row is kept. Codes are kept as published, including the text `N/A`.
 * Y/N flags are booleans. `trade_date` is the day the hedge was agreed (source `TradingDate`),
 * not a delivery day. Both effective dates are inclusive: a row is in force on a day when
 * `effective_start_date <= day <= effective_end_date`. This differs from the generation fleet,
 * where the end is exclusive. `submitted_megawatt_hours` is the total for the whole contract and
 * repeats on every component, so never sum it across components. `calculated_megawatt_hours` is
 * per component. To find the contracts for a day, take the newest snapshot on or before that day
 * (ADR-0006). There is no `processed_at` column: it would change on every run (ADR-0003,
 * ADR-0005).
 *
 * Invalid snapshot (nothing written): the file cannot be read or lacks a column; no rows; a row
 * without contract ID, component, trade date, instrument code or contract status; a date that
 * does not parse; an effective end before the start; a number that is set and is not finite; a
 * flag that is not Y, N or blank; a duplicate key. Unknown code values are not invalid. The
 * effective dates may be blank, in any status. A blank date is null here. Gold decides what a row
 * with no dates means. A snapshot has no expected periods, so it is never partial.
 */
export async function publishHedgeDisclosures(options: {
  bronzeDir: string;
  silverDir: string;
  date: string;
}): Promise<PublishResult> {
  const { silverDir, date } = options;
  const bronze = await findBronze(options.bronzeDir, DATASET, date);
  if (!bronze) return { date, status: "missing" };

  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run("SET TimeZone = 'UTC'");

    // Read as text, then TRY_CAST. The `*_text` columns tell "blank" from "bad".
    const columns = [
      ...TEXT.map(([from, to]) => `nullif(${from}, '') AS ${to}`),
      ...FLAGS.map(([from, to]) => `nullif(${from}, '') AS ${to}_text`),
      ...DATES.flatMap(([from, to]) => [
        `nullif(${from}, '') AS ${to}_text`,
        `TRY_CAST(${from} AS DATE) AS ${to}`,
      ]),
      ...NUMBERS.flatMap(([from, to]) => [
        `nullif(${from}, '') AS ${to}_text`,
        `TRY_CAST(${from} AS DOUBLE) AS ${to}`,
      ]),
    ];
    try {
      await connection.run(
        `CREATE TEMP TABLE hedge AS
         SELECT ${columns.join(",\n           ")}
         FROM read_csv(${lit(bronze.path)}, header = true, all_varchar = true)`,
      );
    } catch (error) {
      return {
        date,
        status: "invalid",
        errors: [`cannot read the file: ${(error as Error).message}`],
      };
    }

    const [check] = (
      await connection.runAndReadAll(
        `SELECT
           count(*) AS rows,
           count(*) FILTER (WHERE hedge_contract_id IS NULL
             OR contract_component IS NULL OR instrument_code IS NULL
             OR contract_status IS NULL OR trade_date_text IS NULL) AS no_ids,
           count(*) FILTER (WHERE (trade_date_text IS NOT NULL AND trade_date IS NULL)
             OR (effective_start_date_text IS NOT NULL AND effective_start_date IS NULL)
             OR (effective_end_date_text IS NOT NULL AND effective_end_date IS NULL)
             OR ${NUMBERS.map(([, to]) => `(${to}_text IS NOT NULL AND (${to} IS NULL OR NOT isfinite(${to})))`).join("\n             OR ")}) AS bad_values,
           count(*) FILTER (WHERE effective_end_date < effective_start_date) AS bad_ranges,
           count(*) FILTER (WHERE ${FLAGS.map(([, to]) => `${to}_text NOT IN ('Y', 'N')`).join("\n             OR ")}) AS bad_flags,
           count(*) - count(DISTINCT (hedge_contract_id, contract_component)) AS duplicates
         FROM hedge`,
      )
    ).getRowObjectsJson() as Array<Record<string, unknown>>;
    const n = (key: string) => Number(check?.[key]);
    const errors: string[] = [];
    if (n("rows") === 0) errors.push("no rows");
    if (n("no_ids") > 0)
      errors.push(
        `${n("no_ids")} rows lack a contract, component, trade date, instrument or status`,
      );
    if (n("bad_values") > 0)
      errors.push(
        `${n("bad_values")} rows have a date or number that does not parse`,
      );
    if (n("bad_ranges") > 0)
      errors.push(`${n("bad_ranges")} rows end before they start`);
    if (n("bad_flags") > 0)
      errors.push(`${n("bad_flags")} rows have a flag that is not Y or N`);
    if (n("duplicates") > 0) errors.push(`${n("duplicates")} duplicate keys`);
    if (errors.length > 0) return { date, status: "invalid", errors };

    const path = join(
      silverDir,
      DATASET,
      `snapshot_date=${date}`,
      "data.parquet",
    );
    await writeParquetAtomically(
      connection,
      `SELECT DATE ${lit(date)} AS snapshot_date,
         trade_date,
         hedge_contract_id, contract_component,
         instrument_code, instrument, option_type_code, option_type, contract_status,
         energy_type_code, volume_type_code, fuel_code, fuel, technology_code, technology,
         effective_start_date, effective_end_date,
         ${FLAGS.map(([, to]) => `${to}_text = 'Y' AS ${to}`).join(",\n         ")},
         zone_code, zone, island,
         ${NUMBERS.map(([, to]) => to).join(",\n         ")},
         ${lit(bronze.fileName)} AS bronze_file_name,
         ${lit(bronze.sha256)} AS bronze_sha256,
         ${bronze.retrievedAt ? `${lit(bronze.retrievedAt)}::TIMESTAMPTZ` : "NULL::TIMESTAMPTZ"} AS retrieved_at
       FROM hedge
       ORDER BY hedge_contract_id, contract_component`,
      path,
    );
    return { date, status: "complete", rows: n("rows"), path };
  } finally {
    connection.closeSync();
  }
}
