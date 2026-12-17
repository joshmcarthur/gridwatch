import { dataPaths } from "../data-root.ts";
import { eachDate, parseDateRange } from "../date-range.ts";
import { publishWeatherNormals } from "./weather-normals.ts";

// npm run publish:weather-normals -- [--from YYYY-MM-DD] [--to YYYY-MM-DD]
// The collector labels the files with one snapshot date, so most dates in a long range have no
// bronze file. They are counted, not listed. Exit code 1 if any snapshot is invalid.
const { from, to } = parseDateRange();
const { bronze, silver } = dataPaths();
let invalid = 0;
let missing = 0;
for (const date of eachDate(from, to)) {
  const result = await publishWeatherNormals({
    bronzeDir: bronze,
    silverDir: silver,
    date,
  });
  if (result.status === "complete") console.log(`${date}: ${result.rows} rows`);
  else if (result.status === "missing") missing++;
  else if (result.status === "invalid") {
    invalid++;
    console.error(`${date}: INVALID ${result.errors.join("; ")}`);
  }
}
if (missing > 0) console.log(`${missing} dates with no snapshot`);
process.exitCode = invalid > 0 ? 1 : 0;
