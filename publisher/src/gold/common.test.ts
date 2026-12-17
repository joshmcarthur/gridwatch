import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  asIso,
  byString,
  type GoldInput,
  goldPartitionPath,
  inputFingerprint,
  listSql,
  shiftDate,
  silverPartitionPath,
  snapshotDate,
  wantedFingerprints,
} from "./common.ts";
import { completenessView } from "./fixtures/completeness.ts";

let root: string;
let silverDir: string;
let goldDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gw-gold-common-"));
  silverDir = join(root, "silver");
  goldDir = join(root, "gold");
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** A one-row gold partition that holds only the version column. */
async function writeGold(table: string, date: string, sha: string) {
  const path = goldPartitionPath(goldDir, table, date);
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

const UPSTREAM: GoldInput = {
  table: "upstream_gold",
  layer: "gold",
  versionColumn: "inputs_sha256",
  completenessDataset: null,
};

const WINDOWED: GoldInput = {
  table: "price_periods",
  layer: "gold",
  versionColumn: "inputs_sha256",
  completenessDataset: null,
  windowDays: 2,
};

const SILVER: GoldInput = {
  table: "some_silver",
  layer: "silver",
  versionColumn: "bronze_sha256",
  completenessDataset: "some_silver",
};

/** A one-row silver partition that holds only the version column. */
async function writeSilver(table: string, date: string, sha: string) {
  const path = silverPartitionPath(silverDir, table, date);
  await mkdir(dirname(path), { recursive: true });
  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run(
      `COPY (SELECT '${sha}' AS bronze_sha256) TO '${path}' (FORMAT parquet)`,
    );
  } finally {
    connection.closeSync();
  }
}

const SNAPSHOTS: GoldInput = {
  table: "some_snapshots",
  layer: "silver",
  versionColumn: "bronze_sha256",
  completenessDataset: null,
  partitionKey: "snapshot_date",
};

/** A one-row snapshot partition that holds only the version column. */
async function writeSnapshot(snapshot: string, sha: string) {
  const path = join(
    silverDir,
    "some_snapshots",
    `snapshot_date=${snapshot}`,
    "data.parquet",
  );
  await mkdir(dirname(path), { recursive: true });
  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run(
      `COPY (SELECT '${sha}' AS bronze_sha256) TO '${path}' (FORMAT parquet)`,
    );
  } finally {
    connection.closeSync();
  }
}

const fingerprintOf = (
  inputs: readonly GoldInput[],
  date: string,
  completeness = completenessView(),
) => inputFingerprint(silverDir, goldDir, 1, inputs, completeness, date);

const wantedOf = (
  inputs: readonly GoldInput[],
  completeness = completenessView(),
) => wantedFingerprints(silverDir, goldDir, 1, inputs, completeness);

// Catches: localeCompare putting "a" next to "A" or "é" next to "e".
test("byString is code-unit order: uppercase before lowercase, accents after ASCII", () => {
  expect(["é", "Z", "a", "A"].sort(byString)).toEqual(["A", "Z", "a", "é"]);
  expect(byString("a", "a")).toBe(0);
});

// Catches: a gold input read from the silver directory, or a changed upstream gold
// fingerprint that does not change the wanted fingerprint (the date would never rebuild).
test("a gold input takes its version from goldDir, and a new upstream fingerprint changes the wanted one", async () => {
  const view = completenessView();
  const wanted = () => wantedOf([UPSTREAM], view);
  expect((await wanted()).size).toBe(0);

  await writeGold("upstream_gold", "2026-10-31", "aaa");
  const first = (await wanted()).get("2026-10-31");
  expect(first).toBeDefined();
  expect(await fingerprintOf([UPSTREAM], "2026-10-31", view)).toBe(first);

  await writeGold("upstream_gold", "2026-10-31", "bbb");
  expect((await wanted()).get("2026-10-31")).not.toBe(first);
});

test("a silver input takes its version from silverDir, not goldDir", async () => {
  const view = completenessView();
  await writeSilver("some_silver", "2026-10-31", "silver-aaa");
  await writeGold("some_silver", "2026-10-31", "gold-bbb");
  const wanted = await wantedOf([SILVER], view);
  expect(wanted.get("2026-10-31")).toBe(
    await fingerprintOf([SILVER], "2026-10-31", view),
  );
  const goldWanted = await wantedOf(
    [
      {
        ...SILVER,
        layer: "gold",
        versionColumn: "inputs_sha256",
        completenessDataset: null,
      },
    ],
    view,
  );
  expect(goldWanted.get("2026-10-31")).not.toBe(wanted.get("2026-10-31"));
});

test("windowDays folds in existing days and still wants a date that has only the subject partition", async () => {
  const d0 = "2026-11-10";
  const d1 = shiftDate(d0, 1);
  const d2 = shiftDate(d0, 2);
  await writeGold("price_periods", d2, "sha-subject");
  const wanted = await wantedOf([WINDOWED]);
  expect([...wanted.keys()]).toEqual([d2]);
  expect(wanted.get(d2)).toBe(await fingerprintOf([WINDOWED], d2));

  await writeGold("price_periods", d0, "sha-old");
  await writeGold("price_periods", d1, "sha-mid");
  const withWindow = await wantedOf([WINDOWED]);
  expect([...withWindow.keys()].sort()).toEqual([d0, d1, d2]);
  expect(withWindow.get(d2)).not.toBe(wanted.get(d2));
  expect(withWindow.get(d2)).toBe(await fingerprintOf([WINDOWED], d2));
});

test("a missing earlier window day is omitted, and a changed window day changes the fingerprint", async () => {
  const d0 = "2026-11-10";
  const d1 = shiftDate(d0, 1);
  const d2 = shiftDate(d0, 2);
  await writeGold("price_periods", d1, "sha-mid");
  await writeGold("price_periods", d2, "sha-subject");
  const before = await fingerprintOf([WINDOWED], d2);
  expect((await wantedOf([WINDOWED])).get(d2)).toBe(before);

  await writeGold("price_periods", d0, "sha-old");
  const withEarly = await fingerprintOf([WINDOWED], d2);
  expect(withEarly).not.toBe(before);
  expect((await wantedOf([WINDOWED])).get(d2)).toBe(withEarly);

  await writeGold("price_periods", d1, "sha-mid-b");
  expect(await fingerprintOf([WINDOWED], d2)).not.toBe(withEarly);
});

// Catches: an optional input that drops a date from the wanted list, or one whose late arrival
// does not change the fingerprint (the date would never rebuild).
test("an optional gold input does not decide which dates are wanted, and its arrival changes the fingerprint", async () => {
  const date = "2026-11-10";
  const optional: GoldInput = {
    ...UPSTREAM,
    table: "extra_gold",
    optional: true,
  };
  await writeGold("upstream_gold", date, "aaa");
  const without = (await wantedOf([UPSTREAM, optional])).get(date);
  expect(without).toBeDefined();
  expect(await fingerprintOf([UPSTREAM, optional], date)).toBe(without);

  await writeGold("extra_gold", date, "bbb");
  const withIt = (await wantedOf([UPSTREAM, optional])).get(date);
  expect(withIt).not.toBe(without);
  expect(await fingerprintOf([UPSTREAM, optional], date)).toBe(withIt);
});

// Catches: a date that reads a snapshot from after it while an older one exists, and a backfill
// before the first snapshot that has no snapshot to read.
test("a snapshot input takes the newest snapshot on or before the date, and the oldest for an earlier date", async () => {
  await writeGold("upstream_gold", "2026-11-01", "g1");
  await writeGold("upstream_gold", "2026-11-10", "g2");
  await writeGold("upstream_gold", "2026-11-20", "g3");
  await writeSnapshot("2026-11-05", "s-early");
  await writeSnapshot("2026-11-15", "s-late");
  expect(snapshotDate(silverDir, "some_snapshots", "2026-11-01")).toBe(
    "2026-11-05",
  );
  expect(snapshotDate(silverDir, "some_snapshots", "2026-11-10")).toBe(
    "2026-11-05",
  );
  expect(snapshotDate(silverDir, "some_snapshots", "2026-11-15")).toBe(
    "2026-11-15",
  );
  const inputs = [UPSTREAM, SNAPSHOTS];
  const wanted = await wantedOf(inputs);
  expect([...wanted.keys()]).toEqual([
    "2026-11-01",
    "2026-11-10",
    "2026-11-20",
  ]);
  for (const date of wanted.keys())
    expect(await fingerprintOf(inputs, date)).toBe(wanted.get(date));
  expect(wanted.get("2026-11-01")).not.toBe(wanted.get("2026-11-20"));
});

// Catches: every date rebuilding when a new snapshot arrives, and a date that needs the new
// snapshot not rebuilding.
test("a new snapshot changes the fingerprint of dates on or after it only", async () => {
  await writeGold("upstream_gold", "2026-11-10", "g1");
  await writeGold("upstream_gold", "2026-11-20", "g2");
  await writeSnapshot("2026-11-05", "s-early");
  const before = await wantedOf([UPSTREAM, SNAPSHOTS]);
  await writeSnapshot("2026-11-15", "s-late");
  const after = await wantedOf([UPSTREAM, SNAPSHOTS]);
  expect(after.get("2026-11-10")).toBe(before.get("2026-11-10"));
  expect(after.get("2026-11-20")).not.toBe(before.get("2026-11-20"));
  expect(await fingerprintOf([UPSTREAM, SNAPSHOTS], "2026-11-20")).toBe(
    after.get("2026-11-20"),
  );
});

// Catches: a version without the snapshot date. Two snapshots can hold the same bronze sha
// (the data did not change), and the gold row names the snapshot date it read.
test("a newer snapshot with the same sha changes the fingerprint of a date that now reads it", async () => {
  await writeGold("upstream_gold", "2026-11-20", "g1");
  await writeSnapshot("2026-11-05", "same-sha");
  const before = await fingerprintOf([UPSTREAM, SNAPSHOTS], "2026-11-20");
  await writeSnapshot("2026-11-15", "same-sha");
  expect(await fingerprintOf([UPSTREAM, SNAPSHOTS], "2026-11-20")).not.toBe(
    before,
  );
});

// Catches: a reader that picks a folder that a failed write left empty (the fingerprint skips it).
test("snapshotDate skips a snapshot folder with no data.parquet", async () => {
  await writeSnapshot("2026-11-05", "s-early");
  await mkdir(join(silverDir, "some_snapshots", "snapshot_date=2026-11-15"), {
    recursive: true,
  });
  expect(snapshotDate(silverDir, "some_snapshots", "2026-11-20")).toBe(
    "2026-11-05",
  );
});

// Catches: snapshot dates setting the gold dates, a table with no snapshot throwing, and a
// snapshot input accepted as the first input.
test("a snapshot input does not decide which dates are wanted, and no snapshot wants no date", async () => {
  await writeGold("upstream_gold", "2026-11-10", "g1");
  expect((await wantedOf([UPSTREAM, SNAPSHOTS])).size).toBe(0);
  expect(
    snapshotDate(silverDir, "some_snapshots", "2026-11-10"),
  ).toBeUndefined();
  await writeSnapshot("2026-11-15", "s");
  await writeSnapshot("2026-11-16", "s2");
  expect([...(await wantedOf([UPSTREAM, SNAPSHOTS])).keys()]).toEqual([
    "2026-11-10",
  ]);
  await expect(wantedOf([SNAPSHOTS, UPSTREAM])).rejects.toThrow(
    "first input sets the dates",
  );
});

// Catches: wanted and written fingerprints that read different snapshots when a snapshot file
// has no version (the wanted one would not match the written one, so the date rebuilds forever).
test("a snapshot with no version is skipped the same way in the wanted and the written fingerprint", async () => {
  await writeGold("upstream_gold", "2026-11-20", "g1");
  await writeSnapshot("2026-11-05", "s-early");
  const path = join(
    silverDir,
    "some_snapshots",
    "snapshot_date=2026-11-15",
    "data.parquet",
  );
  await mkdir(dirname(path), { recursive: true });
  const connection = await (await DuckDBInstance.create(":memory:")).connect();
  try {
    await connection.run(
      `COPY (SELECT NULL::VARCHAR AS bronze_sha256) TO '${path}' (FORMAT parquet)`,
    );
  } finally {
    connection.closeSync();
  }
  const inputs = [UPSTREAM, SNAPSHOTS];
  expect(await fingerprintOf(inputs, "2026-11-20")).toBe(
    (await wantedOf(inputs)).get("2026-11-20"),
  );
});

test("asIso formats a Date and a string as an instant with Z", () => {
  expect(asIso(new Date("2026-07-27T05:50:26.000Z"))).toBe(
    "2026-07-27T05:50:26Z",
  );
  expect(asIso("2026-07-27T05:50:26Z")).toBe("2026-07-27T05:50:26Z");
});

test("listSql quotes values for a DuckDB VARCHAR array", () => {
  expect(listSql([])).toBe("[]::VARCHAR[]");
  expect(listSql(["OTA2201", "O'Hara"])).toBe(
    "['OTA2201', 'O''Hara']::VARCHAR[]",
  );
});
