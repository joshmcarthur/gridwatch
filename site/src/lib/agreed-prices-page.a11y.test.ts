import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const builtPage = fileURLToPath(
  new URL("../../dist/prices/deals/index.html", import.meta.url),
);

test.skipIf(!existsSync(builtPage))(
  "built deals page has two labelled charts, a table and the caption meaning",
  () => {
    const html = readFileSync(builtPage, "utf8");
    expect(html).toMatch(
      /<h1[^>]*>Deals made before each month, and the daily price<\/h1>/,
    );
    expect(html.match(/<svg[^>]*role="img"/g)).toHaveLength(2);
    for (const island of ["ni", "si"]) {
      expect(html).toContain(`id="agreed-price-${island}-title"`);
      expect(html).toContain(`id="agreed-price-${island}-summary"`);
    }
    // A visible label inside each SVG, not only a title.
    expect(html).toMatch(
      /<text[^>]*>Upper North Island, price at Ōtāhuhu<\/text>/,
    );
    expect(html).toMatch(
      /<text[^>]*>Lower South Island, price at Benmore<\/text>/,
    );
    expect(html).toMatch(/<figcaption[ >]/);
    expect(html).toMatch(/<details[ >]/);
    expect(html).toMatch(/<th scope="col"[^>]*>Month<\/th>/);
    expect(html).toContain('aria-labelledby="agreed-prices-table-caption"');
    expect(html).toContain("one day above the band is normal");
    expect(html).toContain("every half-hour of the month");
    // Fixtures: July and September have bands, so 3 days (the 27 July, 26 and 27 September).
    expect(html).toMatch(/of 3 days/);
    expect(html).toContain("No data");
    expect(html).toContain('href="/2026/10/29/"');
  },
);

test.skipIf(!existsSync(builtPage))(
  "built deals page keeps jargon out of the body copy",
  () => {
    const html = readFileSync(builtPage, "utf8");
    const body = html
      .replace(/<svg[\s\S]*?<\/svg>/g, "")
      .replace(/<table[\s\S]*?<\/table>/g, "")
      .replace(/<head[\s\S]*?<\/head>/, "");
    expect(body).not.toMatch(/\bNI\b/);
    expect(body).not.toMatch(/\bSI\b/);
    expect(body).not.toMatch(/OTA2201|BEN2201/);
    expect(body).not.toMatch(/dataset|\btoday\b|\bEMI\b/i);
  },
);
