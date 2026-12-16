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
import { DATASET, publishHedgeDisclosures } from "./hedge-disclosures.ts";

const NAME = "Hedge-disclosures.csv";
let root: string;
let bronzeDir: string;
let silverDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gw-silver-"));
  bronzeDir = join(root, "bronze");
  silverDir = join(root, "silver");
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** Store `csv` in bronze the way the collector does, and add its manifest record. */
async function archive(date: string, csv: string) {
  const sha256 = createHash("sha256").update(csv).digest("hex");
  const path = `${DATASET}/${sha256}/${NAME}`;
  await mkdir(join(bronzeDir, DATASET, sha256), { recursive: true });
  await writeFile(join(bronzeDir, path), csv);
  const record = {
    dataset: DATASET,
    status: "new",
    checked_at: "2026-12-16T00:00:00.000Z",
    retrieved_at: "2026-12-16T00:00:01.000Z",
    sha256,
    path,
    trading_dates: [date],
  };
  await appendFile(
    join(bronzeDir, "manifest.jsonl"),
    `${JSON.stringify(record)}\n`,
  );
  return { sha256 };
}

const fixture = () =>
  readFile(
    join(import.meta.dirname, "fixtures", "hedge-disclosures", NAME),
    "utf8",
  );

const publish = (date: string) =>
  publishHedgeDisclosures({ bronzeDir, silverDir, date });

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

/** Replace one field of one data row. The fixture has no quoted commas. */
function setField(lines: string[], row: number, column: string, value: string) {
  const index = (lines[0] as string).split(",").indexOf(column);
  const fields = (lines[row] as string).split(",");
  fields[index] = value;
  return [...lines.slice(0, row), fields.join(","), ...lines.slice(row + 1)];
}

test("publishes every row with dates parsed, codes kept and provenance", async () => {
  const csv = await fixture();
  const { sha256 } = await archive("2026-12-16", csv);
  const result = await publish("2026-12-16");
  expect(result).toMatchObject({
    status: "complete",
    rows: csv.trimEnd().split("\n").length - 1,
  });
  if (result.status !== "complete") return;
  expect(result.path).toBe(
    join(silverDir, DATASET, "snapshot_date=2026-12-16", "data.parquet"),
  );
  const rows = await query(
    result.path,
    `SELECT hedge_contract_id AS id, contract_component AS component, instrument_code AS instrument,
            contract_status AS status, energy_type_code AS energy, option_type_code AS option_type,
            trade_date::VARCHAR AS traded, effective_start_date::VARCHAR AS start,
            effective_end_date::VARCHAR AS "end", for_all_trading_periods AS all_periods,
            option_swaption AS swaption, isda_schedule_used AS isda, zone_code AS zone, island,
            submitted_megawatt_hours AS submitted, calculated_megawatt_hours AS calculated,
            premium_dollars AS premium, bronze_sha256 = '${sha256}' AS sha_ok,
            strftime(retrieved_at, '%Y-%m-%dT%H:%M:%SZ') AS retrieved
     FROM read_parquet($FILE)
     WHERE hedge_contract_id IN ('12006', '1640769', '1686827', '1686838')
     ORDER BY hedge_contract_id`,
  );
  const common = {
    component: "1",
    sha_ok: true,
    retrieved: "2026-12-16T00:00:01Z",
  };
  expect(rows).toEqual([
    {
      ...common,
      id: "12006", // 2008: calculated MWh and the option flag are blank
      instrument: "CfD",
      status: "Not disputed",
      energy: null,
      option_type: null,
      traded: "2008-07-30",
      start: "2008-09-01",
      end: "2012-08-30",
      all_periods: true,
      swaption: null,
      isda: false,
      zone: "UNI",
      island: "NI",
      submitted: 42749,
      calculated: null,
      premium: null,
    },
    {
      ...common,
      id: "1640769", // Deleted: no dates, zone or island
      instrument: "CfD",
      status: "Deleted",
      energy: "G",
      option_type: null,
      traded: "2025-01-23",
      start: null,
      end: null,
      all_periods: null,
      swaption: null,
      isda: true,
      zone: null,
      island: null,
      submitted: 2142.72,
      calculated: null,
      premium: null,
    },
    {
      ...common,
      id: "1686827", // put option: N/A is kept, premium is set
      instrument: "P",
      status: "Unverified",
      energy: "N/A",
      option_type: "AM",
      traded: "2026-12-11",
      start: "2027-04-01",
      end: "2027-06-30",
      all_periods: true,
      swaption: null,
      isda: false,
      zone: "LSI",
      island: "SI",
      submitted: 21850,
      calculated: 21850,
      premium: 404225,
    },
    {
      ...common,
      id: "1686838",
      instrument: "CfD",
      status: "Verified",
      energy: "N/A",
      option_type: null,
      traded: "2026-12-09",
      start: "2028-01-01",
      end: "2028-12-31",
      all_periods: false,
      swaption: null,
      isda: true,
      zone: "UNI",
      island: "NI",
      submitted: 11895,
      calculated: 11895,
      premium: null,
    },
  ]);
});

test("publishing the same snapshot again gives identical bytes", async () => {
  await archive("2026-12-16", await fixture());
  const first = await publish("2026-12-16");
  if (first.status !== "complete") throw new Error("expected ok");
  const before = await readFile(first.path);
  await publish("2026-12-16");
  expect(await readFile(first.path)).toEqual(before);
});

test("reports a date with no bronze file as missing", async () => {
  expect(await publish("2026-12-16")).toEqual({
    date: "2026-12-16",
    status: "missing",
  });
});

test.each([
  [
    "a duplicate key",
    (lines: string[]) => [...lines, lines[1] as string],
    "1 duplicate keys",
  ],
  [
    "a bad trade date",
    (lines: string[]) => setField(lines, 1, "TradingDate", "never"),
    "1 rows have a date or number that does not parse",
  ],
  [
    "a bad effective date",
    (lines: string[]) => setField(lines, 1, "EffectiveStartDate", "soon"),
    "1 rows have a date or number that does not parse",
  ],
  [
    "an end before the start",
    (lines: string[]) => setField(lines, 1, "EffectiveEndDate", "2008-08-31"),
    "1 rows end before they start",
  ],
  [
    "a non-numeric price",
    (lines: string[]) =>
      setField(lines, 1, "LoadWeightedDollarsPerMegawattHour", "big"),
    "1 rows have a date or number that does not parse",
  ],
  [
    "a bad flag",
    (lines: string[]) => setField(lines, 1, "ForceMajeureClauseFlag", "X"),
    "1 rows have a flag that is not Y or N",
  ],
  [
    "no contract ID",
    (lines: string[]) => setField(lines, 1, "HedgeContractID", ""),
    "1 rows lack a contract, component, trade date, instrument or status",
  ],
  ["no rows", (lines: string[]) => lines.slice(0, 1), "no rows"],
  [
    "a missing column",
    (lines: string[]) => [
      (lines[0] as string).replace("InstrumentCode", "Instrument_Code"),
      ...lines.slice(1),
    ],
    expect.stringContaining("cannot read the file"),
  ],
])(
  "marks a snapshot with %s as invalid and writes nothing",
  async (_name, mutate, error) => {
    const lines = (await fixture()).trimEnd().split("\n");
    // Row 1 is contract 12006: every required value is set.
    await archive("2026-12-16", `${mutate(lines).join("\n")}\n`);
    const result = await publish("2026-12-16");
    expect(result).toMatchObject({ status: "invalid" });
    if (result.status === "invalid")
      expect(result.errors).toContainEqual(error);
    expect(existsSync(join(silverDir, DATASET))).toBe(false);
  },
);
