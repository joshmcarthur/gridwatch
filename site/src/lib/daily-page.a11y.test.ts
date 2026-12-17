import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const builtPage = fileURLToPath(
  new URL("../../dist/2026/09/27/index.html", import.meta.url),
);
const builtMix = fileURLToPath(
  new URL("../../dist/2026/09/26/mix.json", import.meta.url),
);
const julyPage = fileURLToPath(
  new URL("../../dist/2026/07/27/index.html", import.meta.url),
);

test.skipIf(!existsSync(builtPage))(
  "built daily page has landmarks and no unlabeled jargon",
  () => {
    const html = readFileSync(builtPage, "utf8");
    expect(html).toContain('lang="en-NZ"');
    expect(html).toContain("<h1");
    expect(html).toContain("<main");
    expect(html).toContain('aria-label="Other days"');
    expect(html).toContain('class="day-pagination day-pagination-top"');
    expect(html).toContain('class="day-pagination day-pagination-bottom"');
    expect(html.match(/rel="prev"/g)?.length).toBe(2);
    expect(html.match(/rel="next"/g)?.length).toBe(2);
    expect(html).toContain("← Previous day");
    expect(html).toContain("Next day →");
    expect(html).not.toContain("completeness-heading");
    // A daily page is about a finished day, so it never says "today".
    expect(html).not.toMatch(/\btoday\b/i);
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toMatch(/\bEMI\b/);
    expect(html).not.toMatch(/\bEA\b/);
    expect(html).not.toMatch(/\bNI\b/);
    expect(html).not.toMatch(/\bSI\b/);
    expect(html).not.toMatch(/Trading periods/);
    // The three places are named on the map and in "Words on this page", not in the lede.
    expect(html).not.toMatch(/Prices here come from three places/);
    expect(html).toContain('id="word-places"');
    expect(html).not.toMatch(/earlier complete days on this site/);
    expect(html).not.toMatch(/sample points?/i);
    expect(html).not.toMatch(/Otahuhu/);
    expect(html).toMatch(
      /<h3 id="reserve-prices"[^>]*>What reserve cost<\/h3>/,
    );
    if (html.includes('href="#reserve-prices"')) {
      expect(html).toContain('id="reserve-prices"');
    }
    // Fixture data may be a line chart, the older range bars, or the missing-data line.
    expect(
      html.includes('id="reserve-fast-title"') ||
        html.includes('id="reserve-chart-title"') ||
        html.includes("Reserve prices are not ready for this day yet."),
    ).toBe(true);
    expect(html).not.toContain("Not enough earlier days");
    expect(html.indexOf('id="detected-episodes"')).toBeGreaterThan(-1);
    expect(html.indexOf('id="detected-episodes"')).toBeLessThan(
      html.indexOf('id="generation-mix"'),
    );
    expect(html).not.toMatch(
      /reference nodes?|proxy price|interim|dispatch energy/i,
    );
    expect(html).toMatch(/A spread is the price at one place/);
    expect(html).not.toMatch(/trading day|grouped readings|dataset/i);
    expect(html).not.toMatch(/overlapped|grid load|regional price gap/i);
    expect(html).toContain("Words on this page");
    // Catches: blocks after <summary> that lose their gaps, because only a wrapper gets them.
    const body = html.indexOf('class="numbers-body');
    expect(body).toBeGreaterThan(html.indexOf('id="numbers"'));
    for (const block of [
      'class="jump"',
      'class="chart-grid',
      'class="plants',
    ]) {
      expect(html.indexOf(block)).toBeGreaterThan(body);
    }
    // Catches: a jump link at the top of the charts and tables that goes nowhere.
    const jump =
      html.match(/<nav class="jump"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
    const targets = [...jump.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
    expect(targets).toEqual([
      "generation-mix",
      "wholesale-prices",
      "pre-agreed-prices",
      "reserve-prices",
      "energy-flow",
      "fuel-plants",
    ]);
    for (const id of targets) expect(html).toContain(`id="${id}"`);
    // Catches: plants dropped when each fuel shows only its largest five.
    const day = JSON.parse(
      readFileSync(
        fileURLToPath(
          new URL("../../fixtures/days/2026-09-27.json", import.meta.url),
        ),
        "utf8",
      ),
    ) as {
      generation: {
        plants: Array<{
          plant_id: string;
          plant_name: string;
          megawatt_hours: number;
        }>;
      };
    };
    const shown = day.generation.plants.filter(
      (plant) => plant.megawatt_hours > 0,
    );
    const rows = [...html.matchAll(/<th scope="row"[^>]*>([^<]+)<\/th>/g)].map(
      (m) => m[1],
    );
    for (const plant of shown) {
      expect(rows).toContain(
        (plant.plant_name.trim() || plant.plant_id).replaceAll("_", " "),
      );
    }
    expect(html).toMatch(/<summary[^>]*>Show 28 more hydro plants<\/summary>/);
    expect(html).toContain('id="word-wholesale-price"');
    expect(html).toContain('id="word-megawatt-hour"');
    expect(html).toContain('id="word-cents-per-kwh"');
    expect(html).toContain('href="#word-cents-per-kwh"');
    expect(html).toMatch(/wholesale price/i);
    expect(html).toMatch(/household bill/);
    expect(html).toMatch(/kilowatt-hours/);
    expect(html).toContain("How to read this");
    expect(html).toContain('id="word-plant"');
    expect(html).toContain("Generation by plant");
    expect(html).toContain('id="fuel-plants"');
    expect(html).toContain('aria-labelledby="generation-mix"');
    expect(html).toMatch(/<figure[\s>]/);
    expect(html).toContain('role="img"');
    expect(html).toContain(
      'aria-labelledby="generation-mix-chart-title generation-mix-chart-summary"',
    );
    expect(html).toContain(
      'aria-labelledby="generation-battery-chart-title generation-battery-chart-summary"',
    );
    expect(html).toContain("<figcaption");
    expect(html).toMatch(/<table[\s>]/);
    expect(html).toContain('scope="col"');
    expect(html).toContain('scope="row"');
    expect(html).toMatch(/Average megawatts \(MW\)/);
    expect(html).toMatch(/Electricity Authority generation data/);
    expect(html).toContain("Show the numbers as a table");
    expect(html).toContain("Compare with");
    expect(html).toContain("Saturday, 26 September 2026");
    expect(html).toContain('href="/2026/09/26/"');
    expect(html).not.toContain("generation-mix-compare");
    expect(existsSync(builtMix)).toBe(true);
    const mix = JSON.parse(readFileSync(builtMix, "utf8")) as {
      missing: boolean;
      stackSvg?: string;
    };
    expect(mix.missing).toBe(false);
    expect(mix.stackSvg).toContain("generation-mix-compare-title");
  },
);

test.skipIf(!existsSync(builtPage))(
  "built daily page labels both price charts and keeps ids unique",
  () => {
    const html = readFileSync(builtPage, "utf8");
    expect(html).toContain('aria-labelledby="wholesale-prices"');
    expect(html).toMatch(
      /<h3 id="wholesale-prices"[^>]*>What it sold for<\/h3>/,
    );
    expect(html).toContain(
      'aria-labelledby="price-chart-title price-chart-summary"',
    );
    expect(html).toContain(
      'aria-labelledby="price-spread-chart-title price-spread-chart-summary"',
    );
    expect(html).toContain("$/MWh");
    expect(html).toContain("OTA2201");
    expect(html).toContain("HAY2201");
    expect(html).toContain("BEN2201");
    expect(html).toContain("Ōtāhuhu");
    expect(html).toContain("Haywards");
    expect(html).toContain("Benmore");
    expect(html).toContain("Electricity Authority wholesale energy prices");
    const reserveCharts = [
      ...(html.match(/id="reserve-fast-title"/g) ?? []),
      ...(html.match(/id="reserve-slow-title"/g) ?? []),
      ...(html.match(/id="reserve-chart-title"/g) ?? []),
    ].length;
    // Five charts, the price map, two pre-agreed price charts, and the reserve charts.
    expect(html.match(/role="img"/g)?.length).toBe(8 + reserveCharts);
    expect(html).toContain('aria-labelledby="energy-flow"');
    expect(html).toContain(
      'aria-labelledby="energy-sankey-chart-title energy-sankey-chart-summary"',
    );
    expect(html).toMatch(/estimated demand/i);
    expect(html).not.toMatch(
      /gold formula|Generation_MD|sources notes|modelled/i,
    );
    expect(html).not.toMatch(/not published yet/i);
    expect(html).not.toMatch(/not drawn yet/i);
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
  },
);

test.skipIf(!existsSync(builtPage))(
  "the built daily page has a totals sentence, one open numbers section and working anchors",
  () => {
    const html = readFileSync(builtPage, "utf8");
    expect(html).not.toContain('class="stats');
    // No day write-up in this fixture, so the rule-based lede stays.
    expect(html).not.toContain("Written by AI</p>");
    expect(html).toMatch(/The two islands generated [\d,]+ MWh over the day\./);
    expect(html).toContain('<section class="slot numbers" id="numbers"');
    expect(html).toContain("Charts and tables for this day");
    expect(html.indexOf('id="numbers"')).toBeLessThan(
      html.indexOf('id="reserve-prices"'),
    );
    const targets = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) {
      expect(html).toContain(`id="${target}"`);
    }
  },
);

test.skipIf(!existsSync(julyPage))(
  "built 27 July daily page shows generation and wholesale-price charts",
  () => {
    const html = readFileSync(julyPage, "utf8");
    expect(html).toContain('aria-labelledby="generation-mix"');
    expect(html).toContain('id="price-chart-title"');
    expect(html).toContain('id="price-spread-chart-title"');
    expect(html).not.toMatch(/Wholesale prices for this day are missing/);
  },
);

test.skipIf(!existsSync(julyPage) || !existsSync(builtPage))(
  "built daily pages compare the agreed price with the day's average only when the file has it",
  () => {
    const july = readFileSync(julyPage, "utf8");
    expect(july).toContain("Before July began");
    expect(july).toContain("fixed prices ahead of time");
    expect(july).toContain("typical pre-agreed price");
    expect(july).toContain('href="/explainers/pre-agreed-electricity-prices/"');
    expect(july).toContain("data-agreed-price");
    expect(july).toContain('href="#word-agreed-price"');
    expect(july).toContain('id="word-agreed-price"');
    expect(july).toContain('id="pre-agreed-prices"');
    expect(july).toContain('class="pre-agreed-section"');
    expect(july).toContain('id="agreed-price-ni-title"');
    expect(july).toContain("Range of most pre-agreed prices");
    expect(july).toContain("At its low end, one contract in ten was cheaper");
    expect(july).toContain("Days above high end");
    expect(july).toContain("Days below low end");
    expect(july).toContain("27 July 2026");
    expect(july).not.toContain('href="/prices/deals/"');
    // The 27 September file has no agreed price row, so it has no sentence.
    // The year chart still uses the 26 September row and marks 27 September.
    const september = readFileSync(builtPage, "utf8");
    expect(september).not.toContain("data-agreed-price");
    expect(september).toContain('id="pre-agreed-prices"');
    expect(september).toContain("27 September 2026");
    expect(september).not.toContain('href="/prices/deals/"');
  },
);

test.skipIf(!existsSync(julyPage) || !existsSync(builtPage))(
  "built page has the weather block and its credit only where there is weather",
  () => {
    const july = readFileSync(julyPage, "utf8");
    expect(july).toContain("data-weather");
    expect(july).toContain('href="https://open-meteo.com/"');
    expect(july).toContain(
      "Contains modified Copernicus Climate Change Service",
    );
    expect(july).toContain('id="word-weather"');
    // The hourly table is in the disclosure, labelled by its caption, with a jump link.
    expect(july).toContain('id="weather-hourly"');
    expect(july).toContain('aria-labelledby="weather-hourly-caption"');
    expect(july).toContain('href="#weather-hourly"');
    expect(july).toContain(
      "Where the energy went</a> shows as estimated demand",
    );
    // The 27 September fixture has no weather: no sentence, no credit, no words entry.
    const september = readFileSync(builtPage, "utf8");
    expect(september).not.toContain("data-weather");
    expect(september).not.toContain("open-meteo.com");
    expect(september).not.toContain("Copernicus");
    expect(september).not.toContain('id="word-weather"');
    expect(september).not.toContain('id="weather-hourly"');
  },
);
