import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const builtPage = fileURLToPath(
  new URL("../../dist/index.html", import.meta.url),
);

test.skipIf(!existsSync(builtPage))(
  "built homepage has the accepted layout and no banned copy",
  () => {
    const html = readFileSync(builtPage, "utf8");
    expect(html).toContain('lang="en-NZ"');
    expect(html).toContain("<main");
    expect(html).toContain('aria-labelledby="latest-heading"');
    expect(html).toContain('aria-labelledby="conditions-heading"');
    // This week sits in the lead card, beside the map, before the market conditions.
    expect(html.indexOf('class="this-week')).toBeGreaterThan(
      html.indexOf('id="latest-heading"'),
    );
    expect(html.indexOf('class="this-week')).toBeLessThan(
      html.indexOf('id="conditions-heading"'),
    );
    // The latest day's story leads, with a still map at its main moment.
    expect(html).toMatch(/<h2 id="latest-heading"[^>]*>[^<]+<\/h2>/);
    // The latest day's write-up by AI leads, in place of the list of moments.
    expect(html).not.toContain('aria-label="Moments in the day"');
    expect(html).toContain(
      "Benmore was cheaper than Ōtāhuhu all day, and hydro made most",
    );
    expect(html).toMatch(/>See the whole day<\/a>/);
    expect(html).toContain('id="home-map"');
    expect(html.indexOf('id="latest-heading"')).toBeLessThan(
      html.indexOf('id="about-heading"'),
    );
    expect(html).not.toMatch(/Incomplete\./);
    expect(html).toMatch(
      /<h2 id="conditions-heading"[^>]*>How the latest day compares with the past year<\/h2>/,
    );
    expect(html).not.toContain("recent-days-heading");
    expect(html).toContain("Wholesale prices");
    expect(html).not.toMatch(/<h3[^>]*>Supply<\/h3>/);
    expect(html).toContain(
      "At Ōtāhuhu, Haywards and Benmore, wholesale prices averaged",
    );
    // The deals chart is linked once, after the condition cards, only when it has a band.
    expect(html).toContain('href="/prices/deals/"');
    expect(html.indexOf('href="/prices/deals/"')).toBeGreaterThan(
      html.indexOf('id="conditions-heading"'),
    );
    expect(html).toContain("Reserves");
    expect(html).toContain("Regional price differences");
    expect(html).toContain("Gas and coal");
    expect(html).toMatch(/Sun, 27 Sept/);
    expect(html).toContain('href="/2026/09/27/"');
    expect(html).not.toMatch(/observatory/i);
    // Each of the last 7 days has its own row: a link to the day, then what stood out (ADR-0032).
    expect(html).toMatch(
      /<ol class="week-days[^"]*" aria-label="The last 7 days"/,
    );
    expect(html).toMatch(
      /href="\/2026\/07\/27\/"[^>]*>Mon, 27 Jul<\/a><\/span><span class="week-headline"[^>]*>From 5:00pm to 8:30pm, high wholesale prices/,
    );
    expect(html).toMatch(/>Wind reached 1,040 MW at 9:00pm</);
    expect(html).toMatch(/<h3[^>]*>In the last 7 days<\/h3>/);
    expect(html).toContain(
      "Benmore stayed cheaper than Ōtāhuhu all week, and hydro made most",
    );
    expect(html).toContain(
      "The days from 23 to 29 October: each day&#39;s headline",
    );
    expect(html).toContain(
      "Some files for 25 October are incomplete, and the model was told so.",
    );
    expect((html.match(/Written by AI<\/p>/g) ?? []).length).toBe(2);
    expect(html).not.toMatch(/trading day|grouped readings|dataset/i);
    expect(html).not.toMatch(/placeholder homepage/i);
    expect(html).not.toMatch(/green\/amber\/red/);
    expect(html).not.toMatch(/composite score/);
    expect(html).not.toMatch(/\bEMI\b/);
    expect(html).not.toMatch(/\bEA\b/);
    expect(html).not.toMatch(/\bNI\b/);
    expect(html).not.toMatch(/\bSI\b/);
    expect(html).not.toMatch(/\bFIR\b/);
    expect(html).not.toMatch(/\bSIR\b/);
    expect(html).toMatch(/household bill/);
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(html).toMatch(/spare generating capacity/);
    expect(html).not.toMatch(/backup generation/);
    expect(html).toMatch(/Flagged as unusual/);
    expect(html).toMatch(
      /<h2 id="recent-events-heading"[^>]*>Recent write-ups<\/h2>/,
    );
    expect(html).toContain("/2026/07/27/#event-394f75a3bfa948a3");
    expect(html).not.toMatch(/overlapped|grid load|regional price gap/i);
  },
);
