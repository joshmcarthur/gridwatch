import type {
  AgreedPriceIsland,
  SiteDay,
  SiteIndex,
} from "@gridwatch/publisher/site-contract";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import template from "../../fixtures/days/2026-09-27.json";
import {
  type AgreedPriceChart,
  agreedPriceCaption,
  agreedPriceChart,
  agreedPriceChartSvg,
  agreedPriceSummary,
  agreedPriceTable,
} from "./agreed-price-chart.ts";
import { loadSiteDay, loadSiteIndex } from "./site-data.ts";

const previousDataRoot = process.env.DATA_ROOT;
beforeEach(() => {
  process.env.DATA_ROOT = "/tmp/gw-no-gold";
});
afterEach(() => {
  if (previousDataRoot === undefined) delete process.env.DATA_ROOT;
  else process.env.DATA_ROOT = previousDataRoot;
});

function fixtureChart(): AgreedPriceChart {
  const index = loadSiteIndex();
  const chart = agreedPriceChart(
    index,
    (date) => loadSiteDay(date, index),
    "2026-07-27",
  );
  if (!chart) throw new Error("expected a chart");
  return chart;
}

function panelOf(chart: AgreedPriceChart, island: "NI" | "SI") {
  const panel = chart.panels.find((p) => p.island === island);
  if (!panel) throw new Error("expected a panel");
  return panel;
}

const row = (
  island: "NI" | "SI",
  overrides: Partial<AgreedPriceIsland> = {},
): AgreedPriceIsland => ({
  island,
  zone_code: island === "NI" ? "UNI" : "LSI",
  point_of_connection: island === "NI" ? "OTA2201" : "BEN2201",
  delivery_month: "2026-01-01",
  enough_trades: true,
  p10_price: 50,
  p50_price: 100,
  p90_price: 150,
  ...overrides,
});

interface Synthetic {
  date: string;
  /** Daily average at both nodes. Null for no price. */
  mean: number | null;
  /** Null for no `agreed_prices` field. */
  rows: AgreedPriceIsland[] | null;
}

/** An in-memory loader over copies of a real fixture day. */
function synthetic(items: Synthetic[]) {
  const days = new Map<string, SiteDay>();
  for (const item of items) {
    const day = structuredClone(template) as unknown as SiteDay;
    day.trading_date = item.date;
    for (const node of day.prices.nodes) node.daily.mean_price = item.mean;
    if (item.rows === null) delete day.agreed_prices;
    else
      day.agreed_prices = {
        silver_tables: [],
        gold_tables: [],
        datasets: [],
        state: "complete",
        missing_periods: [],
        analysis_version: 1,
        inputs_sha256: "x",
        islands: item.rows,
      } as unknown as SiteDay["agreed_prices"];
    days.set(item.date, day);
  }
  const index = {
    days: items.map((item) => ({ date: item.date })),
  } as unknown as SiteIndex;
  const load = (date: string) => {
    const day = days.get(date);
    if (!day) throw new Error(`no ${date}`);
    return day;
  };
  return { index, load };
}

function build(
  items: Synthetic[],
  selectedDate = items[0]?.date ?? "2026-01-01",
): AgreedPriceChart {
  const { index, load } = synthetic(items);
  const chart = agreedPriceChart(index, load, selectedDate);
  if (!chart) throw new Error("expected a chart");
  return chart;
}

const both = (overrides: Partial<AgreedPriceIsland> = {}) => [
  row("NI", overrides),
  row("SI", overrides),
];

describe("on the fixtures", () => {
  test("both islands have July and September bands at the fixture percentiles", () => {
    const chart = fixtureChart();
    const ni = panelOf(chart, "NI");
    const july = ni.months.find((m) => m.month === "2026-07");
    const sept = ni.months.find((m) => m.month === "2026-09");
    expect([july?.p10, july?.p50, july?.p90]).toEqual([89.25, 138.55, 185]);
    expect([sept?.p10, sept?.p50, sept?.p90]).toEqual([53, 71.65, 98.85]);
    const si = panelOf(chart, "SI");
    const siJuly = si.months.find((m) => m.month === "2026-07");
    expect([siJuly?.p10, siJuly?.p50, siJuly?.p90]).toEqual([
      77.42, 123.2, 165.44,
    ]);
    expect(panelOf(chart, "NI").poc).toBe("OTA2201");
    expect(panelOf(chart, "SI").poc).toBe("BEN2201");
  });

  test("all 12 months in the selected year are present", () => {
    const months = panelOf(fixtureChart(), "NI").months.map((m) => m.month);
    expect(months).toEqual([
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
    ]);
  });

  test("August (no days) and October (a day, no section) are gaps, not zeros", () => {
    const chart = fixtureChart();
    for (const month of ["2026-08", "2026-10"]) {
      const m = panelOf(chart, "NI").months.find((x) => x.month === month);
      expect(m?.status).toBe("no_data");
      expect(m?.p10).toBeNull();
      expect(m?.p50).toBeNull();
      expect(m?.p90).toBeNull();
    }
    const aug = panelOf(chart, "NI").months.find((m) => m.month === "2026-08");
    expect(aug?.days).toBe(0);
    const oct = panelOf(chart, "NI").months.find((m) => m.month === "2026-10");
    expect(oct?.days).toBe(1);
    // Two bands are drawn, so the SVG holds two month rects and no rect starts at zero height.
    const svg = agreedPriceChartSvg(chart, panelOf(chart, "NI"));
    expect(svg.match(/<rect /g)?.length).toBe(2);
    expect(svg).not.toContain("NaN");
  });

  test("September uses the 26 September row, although 27 September is later", () => {
    const sept = panelOf(fixtureChart(), "NI").months.find(
      (m) => m.month === "2026-09",
    );
    expect(sept?.p50).toBe(71.65);
    expect(sept?.status).toBe("ok");
  });

  test("the chart covers the full selected calendar year", () => {
    const chart = fixtureChart();
    const december = panelOf(chart, "NI").months.at(-1);
    expect(chart.range[0].toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(chart.range[1].toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(december?.end.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  test("the domain is shared, starts at zero and holds the highest mean and P90", () => {
    const chart = fixtureChart();
    expect(chart.domain[0]).toBe(0);
    // Highest daily mean in the fixtures is 248.67 at Ōtāhuhu, which is below 300.
    expect(chart.domain[1]).toBe(300);
    expect(chart.domain[1]).toBeGreaterThanOrEqual(248.67);
  });

  test("the daily series covers every date, and 26 and 27 September join up", () => {
    const ni = panelOf(fixtureChart(), "NI");
    expect(ni.daily).toHaveLength(365);
    const priced = ni.daily
      .filter((d) => d.mean !== null)
      .map((d) => d.date.toISOString().slice(0, 10));
    expect(priced).toEqual([
      "2026-07-27",
      "2026-09-26",
      "2026-09-27",
      "2026-10-29",
    ]);
    const svg = agreedPriceChartSvg(fixtureChart(), ni);
    // 26 and 27 September are one segment (one L). Nothing bridges the empty months, and the
    // two lone days are dots.
    const line = svg.match(/aria-label="line">\s*<path d="([^"]+)"/);
    expect(line?.[1]?.match(/L/g)?.length).toBe(1);
    expect(line?.[1]).not.toMatch(/L[^M]*L/);
    expect(svg.match(/<circle /g)?.length).toBe(3);
    expect(svg).toContain("27 July 2026 · Ōtāhuhu daily average 25c");
  });

  test("the svg has a role, ids, a visible label and hover text in cents and dollars", () => {
    const chart = fixtureChart();
    const svg = agreedPriceChartSvg(chart, panelOf(chart, "NI"));
    expect(svg).toContain('role="img"');
    expect(svg).toContain('id="agreed-price-ni-title"');
    expect(svg).toContain('id="agreed-price-ni-summary"');
    expect(svg).toContain("Upper North Island, price at Ōtāhuhu");
    const monthTicks = [
      ...svg.matchAll(
        /<text[^>]*>(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept|Oct|Nov|Dec)<\/text>/g,
      ),
    ].map((match) => match[1]);
    expect(monthTicks).toEqual(["Jan", "Mar", "May", "Jul", "Sept", "Nov"]);
    expect(svg).toContain(
      "July 2026 · low end 8.9c · typical pre-agreed price 14c ($139/MWh) · high end 19c",
    );
    const si = agreedPriceChartSvg(chart, panelOf(chart, "SI"));
    expect(si).toContain("Lower South Island, price at Benmore");
  });

  test("the summary and caption count days from the data", () => {
    const chart = fixtureChart();
    expect(agreedPriceSummary(chart, panelOf(chart, "NI"))).toBe(
      "On 27 July 2026, the daily average at Ōtāhuhu was 25c per kWh. It was above the high end. The low end was 8.9c, the typical pre-agreed price was 14c, and the high end was 19c. Across 2026, typical pre-agreed prices for the Upper North Island ranged from 7.2c (September 2026) to 14c (July 2026) per kWh.",
    );
    const caption = agreedPriceCaption(chart);
    expect(caption).toContain("In 2026, the daily average at Ōtāhuhu");
    expect(caption).toContain("of 3 days");
    expect(caption).toContain(
      "At Benmore it was below the low end on 3 and above the high end on none.",
    );
  });

  test("the table says why a month has no price and never writes a gap as zero", () => {
    const table = agreedPriceTable(fixtureChart());
    const august = table.rows.find(
      (r) => r[0] === "Upper North Island, August 2026",
    );
    expect(august?.slice(1, 4)).toEqual(["No data", "No data", "No data"]);
    expect(august?.at(-1)).toBe("0");
    const july = table.rows.find(
      (r) => r[0] === "Upper North Island, July 2026",
    );
    expect(july?.slice(1, 4)).toEqual(["89.25", "138.55", "185.00"]);
    expect(table.headers).toContain("Low end ($/MWh)");
    expect(table.headers).toContain("High end ($/MWh)");
    expect(table.headers).toContain("Days below low end");
    expect(table.headers).toContain("Days above high end");
    expect(table.headers).toHaveLength(table.rows[0]?.length ?? -1);
    expect(table.rows.flat()).not.toContain("0.00");
  });
});

describe("on synthetic days", () => {
  test("fewer than 30 contracts is a gap with its own text", () => {
    const chart = build([
      {
        date: "2026-03-10",
        mean: 80,
        rows: both({
          enough_trades: false,
          p10_price: null,
          p50_price: null,
          p90_price: null,
        }),
      },
      { date: "2026-04-10", mean: 80, rows: both() },
    ]);
    const march = panelOf(chart, "NI").months.find(
      (month) => month.month === "2026-03",
    );
    expect(march?.status).toBe("few_deals");
    expect(march?.p50).toBeNull();
    const table = agreedPriceTable(chart);
    const marchRow = table.rows.find(
      (row) => row[0] === "Upper North Island, March 2026",
    );
    expect(marchRow?.slice(1, 4)).toEqual([
      "Fewer than 30 contracts",
      "Fewer than 30 contracts",
      "Fewer than 30 contracts",
    ]);
  });

  test("the later day in a month wins", () => {
    const chart = build([
      { date: "2026-03-05", mean: 80, rows: both({ p50_price: 90 }) },
      { date: "2026-03-20", mean: 80, rows: both({ p50_price: 110 }) },
    ]);
    expect(
      panelOf(chart, "NI").months.find((month) => month.month === "2026-03")
        ?.p50,
    ).toBe(110);
  });

  test("days above and below count against P90 and P10, and equal counts as within", () => {
    const means = [49, 50, 100, 150, 151, 200];
    const chart = build(
      means.map((mean, at) => ({
        date: `2026-03-0${at + 1}`,
        mean,
        rows: at === 0 ? both() : null,
      })),
    );
    const march = panelOf(chart, "NI").months.find(
      (month) => month.month === "2026-03",
    );
    expect(march?.below).toBe(1);
    expect(march?.above).toBe(2);
    expect(march?.days).toBe(6);
    expect(march?.highest).toBe(200);
    expect(march?.meanOfMeans).toBeCloseTo(116.67, 1);
  });

  test("a lone day gets a dot, and a null day breaks the line", () => {
    const chart = build([
      { date: "2026-03-01", mean: 60, rows: both() },
      { date: "2026-03-02", mean: 70, rows: null },
      { date: "2026-03-03", mean: null, rows: null },
      { date: "2026-03-04", mean: 80, rows: null },
    ]);
    const svg = agreedPriceChartSvg(chart, panelOf(chart, "NI"));
    expect(svg.match(/<circle /g)?.length).toBe(2);
  });

  test("a selected year has 12 slots and leaves the other year out", () => {
    const items: Synthetic[] = [];
    for (let at = 0; at < 13; at++) {
      const year = 2025 + Math.floor((10 + at) / 12);
      const month = String(((10 + at) % 12) + 1).padStart(2, "0");
      items.push({
        date: `${year}-${month}-${at === 12 ? "21" : "15"}`,
        mean: 100,
        rows: both({ p50_price: 100 + at }),
      });
    }
    const chart = build(items, "2026-11-21");
    expect(chart.range[0].toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(chart.range[1].toISOString()).toBe("2027-01-01T00:00:00.000Z");
    for (const panel of chart.panels) {
      expect(panel.months).toHaveLength(12);
      expect(panel.months.filter((m) => m.status === "ok")).toHaveLength(11);
    }
    const svg = agreedPriceChartSvg(chart, panelOf(chart, "SI"));
    expect(svg.match(/<rect /g)?.length).toBe(11);
  });

  test("the builder returns null when no month has a band", () => {
    const { index, load } = synthetic([
      { date: "2026-03-01", mean: 60, rows: null },
      {
        date: "2026-03-02",
        mean: 60,
        rows: both({
          enough_trades: false,
          p10_price: null,
          p50_price: null,
          p90_price: null,
        }),
      },
    ]);
    expect(agreedPriceChart(index, load, "2026-03-01")).toBeNull();
  });

  test("a singular day count says 1 day", () => {
    const chart = build([{ date: "2026-03-01", mean: 80, rows: both() }]);
    expect(agreedPriceCaption(chart)).toContain("of 1 day,");
  });
});
