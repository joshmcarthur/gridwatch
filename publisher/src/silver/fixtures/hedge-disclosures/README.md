# Hedge disclosures fixture

Real extract of the hedge arrangement disclosures file. It keeps the header and every row for nine contracts:

| Contract | What it covers |
| --- | --- |
| `12006` | A 2008 CfD. Calculated MWh, time-weighted price and the option and demand response flags are blank. |
| `1667009` | A CfD with two components, in zone `CNI`. |
| `1640769` | A `Deleted` CfD with blank effective dates and blank zone and island. |
| `1685213` | A CfD in zone `USI`. |
| `1686742` | A quarterly CfD in zone `UNI`. |
| `1686746` | A monthly CfD in zone `LSI`. |
| `1686827` | A put option (`P`) with a premium. |
| `1686838` | A CfD that does not cover all trading periods (`ForAllTradingPeriodsFlag` is `N`). |
| `1686851` | An FPVV contract with three components. |

| File | Source |
| --- | --- |
| `Hedge-disclosures.csv` | <https://emidatasets.blob.core.windows.net/publicdata/Datasets/Forward%20markets/Hedge%20arrangement%20disclosures/Hedge-disclosures.csv> |

Fetched anonymously with the collector on 2026-12-16. The source overwrites this file in place, so the file name carries no date.

Some text fields hold quoted commas, so `awk -F,` cannot select rows. We used DuckDB (`read_csv` with `header = true, all_varchar = true`) only to find the line numbers of the rows with these `HedgeContractID` values. Then `sed -n` cut those lines, and the header line, from the original file. The fixture bytes are real source bytes.
