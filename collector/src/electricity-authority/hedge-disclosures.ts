import { archiveFile, type ManifestRecord } from "../archive.ts";
import { BLOB } from "./blob.ts";

export const DATASET = "hedge_disclosures";
const FILE =
  "Datasets/Forward%20markets/Hedge%20arrangement%20disclosures/Hedge-disclosures.csv";
const HUB_URL =
  "https://www.ea.govt.nz/data-and-insights/datasets/forward-markets/hedge-arrangement-disclosures/";

export interface CollectOptions {
  bronzeDir: string;
  /**
   * Snapshot date, `YYYY-MM-DD`. The source file has no date and the source overwrites it in
   * place. The CLI uses today's NZ date. Tests pass an explicit date (ADR-0006).
   */
  date: string;
  /** Override for tests. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** Archive the hedge arrangement disclosures file into bronze. A failed download throws. */
export function collectHedgeDisclosures(
  options: CollectOptions,
): Promise<ManifestRecord> {
  const baseUrl = options.baseUrl ?? BLOB;
  return archiveFile({
    bronzeDir: options.bronzeDir,
    dataset: DATASET,
    url: `${baseUrl}/${FILE}`,
    hubUrl: HUB_URL,
    tradingDates: [options.date],
    fetch: options.fetch,
  });
}
