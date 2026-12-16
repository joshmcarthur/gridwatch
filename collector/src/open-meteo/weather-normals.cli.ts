import { parseArgs } from "node:util";
import { dataPaths } from "../data-root.ts";
import { collectWeatherNormals } from "./weather-normals.ts";

// npm run collect:weather-normals
// 30 calls, one after the other. A call already in the manifest is skipped.
// Exit code 1 if any call failed.
parseArgs({ args: process.argv.slice(2), strict: true, options: {} });
const { records, failed } = await collectWeatherNormals({
  bronzeDir: dataPaths().bronze,
});
for (const r of records) console.log(`${r.status} ${r.source_url}`);
console.log(`${records.length} requests`);
for (const f of failed) console.error(`${f.date}: FAILED ${f.error}`);
process.exitCode = failed.length > 0 ? 1 : 0;
