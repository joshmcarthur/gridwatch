/*
 * Chart of the pre-agreed price range for each month against the daily average
 * price. Each daily page draws the calendar year that holds the selected day.
 *
 * - Time axis: UTC, January to December of the selected year.
 * - Two SVGs in one `ChartFigure`, one per island, with one legend, caption and table. Both share
 *   one y domain from zero. Each SVG draws its own visible label, because `<title>` is not visible.
 * - Each month has a shaded P10 to P90 band and a flat P50 line. The daily average is a thin line
 *   over every calendar date, null where a date has no price, so no line bridges an empty month.
 * - A month with no usable section, or fewer than 30 contracts, has no band.
 *   The table says "No data" or "Fewer than 30 contracts", never zero.
 * - The selected day gets a vertical marker and a larger dot. Hover text is on
 *   the monthly bands and the selected-day dot. The table has one row per island
 *   and month.
 * - Data comes from the site day files the build already loads: the newest snapshot in each
 *   month. No new JSON, no client script. Axis and hover use cents per kWh, the table $/MWh.
 */
import type { SiteIndex } from "@gridwatch/publisher/site-contract";
import {
  centsPerKwh,
  placeName,
} from "@gridwatch/publisher/story/price-regions.ts";
import * as Plot from "@observablehq/plot";
import { renderPlot } from "./chart-svg.ts";
import { ZONE_REGION } from "./daily-page.ts";
import { islandColour } from "./event-page.ts";
import { isLonePoint } from "./line-plot.ts";
import type { DayLoader } from "./market-conditions.ts";
import type { PriceIsland } from "./price-chart.ts";

export const AGREED_MISSING = "Pre-agreed prices aren't in the files yet.";

const DAY_MS = 24 * 60 * 60 * 1000;
const NO_DATA = "No data";
const FEW_CONTRACTS = "Fewer than 30 contracts";

/** One panel per island. The node is the one the agreed price is compared with. */
const ISLANDS: Array<{ island: PriceIsland; zone: string; poc: string }> = [
  { island: "NI", zone: "UNI", poc: "OTA2201" },
  { island: "SI", zone: "LSI", poc: "BEN2201" },
];

const monthYear = new Intl.DateTimeFormat("en-NZ", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const monthShort = new Intl.DateTimeFormat("en-NZ", {
  month: "short",
  timeZone: "UTC",
});
const money = new Intl.NumberFormat("en-NZ", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const wholeMoney = new Intl.NumberFormat("en-NZ", { maximumFractionDigits: 0 });

export type AgreedStatus = "ok" | "few_deals" | "no_data";

export interface AgreedMonth {
  /** `YYYY-MM`. */
  month: string;
  label: string;
  /** Start of the month, or of the first day on the site. */
  start: Date;
  /** Start of the next month, or the day after the last day on the site. */
  end: Date;
  /** $/MWh. All three are null unless `status` is `ok`. */
  p10: number | null;
  p50: number | null;
  p90: number | null;
  status: AgreedStatus;
  /** Days in this month with a daily average. */
  days: number;
  /** Days with an average above P90. Zero unless `status` is `ok`. */
  above: number;
  /** Days with an average below P10. Zero unless `status` is `ok`. */
  below: number;
  meanOfMeans: number | null;
  highest: number | null;
}

export interface AgreedPanel {
  island: PriceIsland;
  poc: string;
  region: string;
  months: AgreedMonth[];
  /** One entry per calendar date in the range. Null where the date has no average. */
  daily: Array<{ date: Date; mean: number | null }>;
}

export interface AgreedPriceChart {
  panels: AgreedPanel[];
  /** Y domain in $/MWh, shared by both panels, from zero. */
  domain: [number, number];
  /** Full calendar year that holds the selected day. */
  range: [Date, Date];
  year: number;
  selectedDate: string;
  selectedLabel: string;
}

const utcDate = (date: string) => new Date(`${date}T00:00:00Z`);
const dateKey = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Builds the chart from the day files the build already loads. Null when no month has a band,
 * so the page never draws a chart of nothing. A month with no usable section is a gap, never zero.
 */
export function agreedPriceChart(
  index: SiteIndex,
  loadDay: DayLoader,
  selectedDate: string,
): AgreedPriceChart | null {
  const year = Number(selectedDate.slice(0, 4));
  const dates = index.days
    .map((day) => day.date)
    .filter((date) => date.startsWith(`${year}-`))
    .sort();
  if (!index.days.some((day) => day.date === selectedDate)) return null;
  const days = dates.map((date) => loadDay(date));
  const start = utcDate(`${year}-01-01`);
  const end = utcDate(`${year + 1}-01-01`);

  const panels = ISLANDS.map(({ island, zone, poc }): AgreedPanel => {
    const means = new Map<string, number | null>();
    for (const day of days) {
      const node = day.prices.nodes.find((n) => n.point_of_connection === poc);
      means.set(
        day.trading_date,
        day.prices.state === "missing"
          ? null
          : (node?.daily.mean_price ?? null),
      );
    }
    const daily: AgreedPanel["daily"] = [];
    for (let at = start.getTime(); at < end.getTime(); at += DAY_MS) {
      const date = new Date(at);
      daily.push({ date, mean: means.get(dateKey(date)) ?? null });
    }
    const months = monthKeys(start, end).map((month): AgreedMonth => {
      const monthStart = utcDate(`${month}-01`);
      const next = new Date(
        Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1),
      );
      // The newest snapshot in the month that has a row for this island.
      const row = days
        .filter((day) => day.trading_date.startsWith(month))
        .sort((a, b) => b.trading_date.localeCompare(a.trading_date))
        .flatMap((day) =>
          day.agreed_prices && day.agreed_prices.state !== "missing"
            ? day.agreed_prices.islands.filter((r) => r.zone_code === zone)
            : [],
        )[0];
      const ok =
        row?.enough_trades &&
        row.p10_price !== null &&
        row.p50_price !== null &&
        row.p90_price !== null;
      const p10 = ok ? row.p10_price : null;
      const p90 = ok ? row.p90_price : null;
      const values = daily
        .filter((d) => dateKey(d.date).startsWith(month))
        .map((d) => d.mean)
        .filter((m): m is number => m !== null);
      return {
        month,
        label: monthYear.format(monthStart),
        start: monthStart,
        end: next,
        p10,
        p50: ok ? row.p50_price : null,
        p90,
        status: ok ? "ok" : row === undefined ? "no_data" : "few_deals",
        days: values.length,
        above: p90 === null ? 0 : values.filter((v) => v > p90).length,
        below: p10 === null ? 0 : values.filter((v) => v < p10).length,
        meanOfMeans:
          values.length === 0
            ? null
            : values.reduce((sum, v) => sum + v, 0) / values.length,
        highest: values.length === 0 ? null : Math.max(...values),
      };
    });
    return { island, poc, region: ZONE_REGION[zone] ?? zone, months, daily };
  });

  if (!panels.some((panel) => panel.months.some((m) => m.status === "ok")))
    return null;
  const plotted = panels.flatMap((panel) => [
    ...panel.daily.map((d) => d.mean),
    ...panel.months.map((m) => m.p90),
  ]);
  const highest = Math.max(
    0,
    ...plotted.filter((v): v is number => v !== null),
  );
  // Whole tens of cents, so the axis ends on a tick.
  return {
    panels,
    domain: [0, Math.max(100, Math.ceil(highest / 100) * 100)],
    range: [start, end],
    year,
    selectedDate,
    selectedLabel: new Intl.DateTimeFormat("en-NZ", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(utcDate(selectedDate)),
  };
}

function monthKeys(start: Date, end: Date): string[] {
  const keys: string[] = [];
  const lastDay = new Date(end.getTime() - DAY_MS);
  const stop = lastDay.getUTCFullYear() * 12 + lastDay.getUTCMonth();
  for (
    let at = start.getUTCFullYear() * 12 + start.getUTCMonth();
    at <= stop;
    at++
  ) {
    const year = Math.floor(at / 12);
    keys.push(`${year}-${String((at % 12) + 1).padStart(2, "0")}`);
  }
  return keys;
}

function banded(panel: AgreedPanel): AgreedMonth[] {
  return panel.months.filter((m) => m.status === "ok");
}

function rangeLabel(chart: AgreedPriceChart): string {
  return String(chart.year);
}

const place = (panel: AgreedPanel) => placeName(panel.poc);

function agreedPanelLabel(panel: AgreedPanel): string {
  return `${panel.region}, price at ${place(panel)}`;
}

/** Days in months with a band, and how many were outside the pre-agreed range. */
function dayCounts(panel: AgreedPanel) {
  const months = banded(panel);
  return {
    total: months.reduce((sum, m) => sum + m.days, 0),
    above: months.reduce((sum, m) => sum + m.above, 0),
    below: months.reduce((sum, m) => sum + m.below, 0),
  };
}

const count = (n: number) => (n === 0 ? "none" : String(n));
const daysOf = (count: number) => `${count} ${count === 1 ? "day" : "days"}`;
const selectedPoint = (chart: AgreedPriceChart, panel: AgreedPanel) =>
  panel.daily.find((day) => dateKey(day.date) === chart.selectedDate);

function selectedBand(chart: AgreedPriceChart, panel: AgreedPanel) {
  return panel.months.find(
    (month) => month.month === chart.selectedDate.slice(0, 7),
  );
}

function pricePosition(
  value: number,
  low: number,
  high: number,
): "below the low end" | "above the high end" | "inside the range" {
  if (value < low) return "below the low end";
  if (value > high) return "above the high end";
  return "inside the range";
}

/** The text alternative for one panel. Numbers come from the data. */
export function agreedPriceSummary(
  chart: AgreedPriceChart,
  panel: AgreedPanel,
): string {
  const months = banded(panel);
  if (months.length === 0) return AGREED_MISSING;
  const byMiddle = [...months].sort((a, b) => (a.p50 ?? 0) - (b.p50 ?? 0));
  const low = byMiddle[0] as AgreedMonth;
  const high = byMiddle.at(-1) as AgreedMonth;
  const { total, above, below } = dayCounts(panel);
  const middle =
    low === high
      ? `was ${centsPerKwh(low.p50 as number)} per kWh in ${low.label}`
      : `ranged from ${centsPerKwh(low.p50 as number)} (${low.label}) to ${centsPerKwh(high.p50 as number)} (${high.label}) per kWh`;
  const selected = selectedPoint(chart, panel);
  const selectedMonth = selectedBand(chart, panel);
  if (
    selected?.mean === null ||
    selected?.mean === undefined ||
    selectedMonth?.status !== "ok"
  ) {
    return `In ${rangeLabel(chart)}, the typical pre-agreed price for the ${panel.region} ${middle}. The daily average at ${place(panel)} was below the low end on ${count(below)} of ${daysOf(total)} and above the high end on ${count(above)}.`;
  }
  const position = pricePosition(
    selected.mean,
    selectedMonth.p10 as number,
    selectedMonth.p90 as number,
  );
  return `On ${chart.selectedLabel}, the daily average at ${place(panel)} was ${centsPerKwh(selected.mean)} per kWh. It was ${position}. The low end was ${centsPerKwh(selectedMonth.p10 as number)}, the typical pre-agreed price was ${centsPerKwh(selectedMonth.p50 as number)}, and the high end was ${centsPerKwh(selectedMonth.p90 as number)}. Across ${chart.year}, typical pre-agreed prices for the ${panel.region} ${middle}.`;
}

/** One sentence from the data, with no reason given. Null when no panel has a month with a band. */
export function agreedPriceCaption(chart: AgreedPriceChart): string | null {
  const parts: string[] = [];
  let first: number | null = null;
  for (const panel of chart.panels) {
    const { total, above, below } = dayCounts(panel);
    if (total === 0) continue;
    if (first === null) {
      first = total;
      parts.push(
        `In ${rangeLabel(chart)}, the daily average at ${place(panel)} was below the low end on ${count(below)} of ${daysOf(total)}, and above the high end on ${count(above)}.`,
      );
    } else {
      const of = total === first ? "" : ` of ${daysOf(total)}`;
      parts.push(
        `At ${place(panel)} it was below the low end on ${count(below)} and above the high end on ${count(above)}${of}.`,
      );
    }
  }
  return parts.length === 0 ? null : parts.join(" ");
}

const cents = (dollarsPerMwh: number) => dollarsPerMwh / 10;

function hoverTitle(month: AgreedMonth): string {
  const average =
    month.meanOfMeans === null
      ? ""
      : ` · daily prices averaged ${centsPerKwh(month.meanOfMeans)}`;
  return `${month.label} · low end ${centsPerKwh(month.p10 as number)} · typical pre-agreed price ${centsPerKwh(month.p50 as number)} ($${wholeMoney.format(month.p50 as number)}/MWh) · high end ${centsPerKwh(month.p90 as number)}${average}`;
}

/** Month bands and typical prices under a thin line of daily averages. */
export function agreedPriceChartSvg(
  chart: AgreedPriceChart,
  panel: AgreedPanel,
): string {
  const colour = islandColour(panel.island);
  const months = banded(panel).map((m) => ({
    start: m.start,
    end: m.end,
    low: cents(m.p10 as number),
    middle: cents(m.p50 as number),
    high: cents(m.p90 as number),
    title: hoverTitle(m),
  }));
  const means = panel.daily.map((d) => d.mean);
  const rows = panel.daily.map((d, at) => ({
    // Midday, so a day's point sits inside its own day.
    at: new Date(d.date.getTime() + DAY_MS / 2),
    value: d.mean === null ? null : cents(d.mean),
    lone: isLonePoint(means, at),
  }));
  const selected = panel.daily
    .filter((day) => dateKey(day.date) === chart.selectedDate)
    .filter((day) => day.mean !== null)
    .map((day) => ({
      at: new Date(day.date.getTime() + DAY_MS / 2),
      value: cents(day.mean as number),
      title: `${chart.selectedLabel} · ${place(panel)} daily average ${centsPerKwh(day.mean as number)}`,
    }));
  const ticks = panel.months
    .filter((_, at) => at % 2 === 0)
    .map((m) => m.start);
  const marginTop = 28;
  const marginLeft = 40;
  return renderPlot(
    {
      height: 224,
      marginBottom: 30,
      marginTop,
      marginLeft,
      marginRight: 12,
      x: {
        type: "utc",
        domain: chart.range,
        label: null,
        ticks,
        tickFormat: (value: Date) => monthShort.format(value),
      },
      y: {
        domain: [0, cents(chart.domain[1])],
        label: null,
        grid: true,
        ticks: 4,
        tickFormat: (value: number) => `${value}c`,
      },
      marks: [
        Plot.rect(months, {
          x1: "start",
          x2: "end",
          y1: "low",
          y2: "high",
          fill: colour,
          fillOpacity: 0.28,
          title: "title",
        }),
        Plot.ruleY(months, {
          x1: "start",
          x2: "end",
          y: "middle",
          stroke: colour,
          strokeWidth: 2,
        }),
        Plot.line(rows, {
          x: "at",
          y: "value",
          stroke: "var(--color-ink)",
          strokeWidth: 1,
        }),
        Plot.dot(
          rows.filter((row) => row.lone),
          { x: "at", y: "value", fill: "var(--color-ink)", r: 2 },
        ),
        Plot.ruleX(selected, {
          x: "at",
          stroke: "var(--color-ink)",
          strokeDasharray: "2,3",
          strokeOpacity: 0.6,
        }),
        Plot.dot(selected, {
          x: "at",
          y: "value",
          fill: colour,
          stroke: "var(--color-ink)",
          strokeWidth: 1.5,
          r: 4,
          title: "title",
        }),
        Plot.text([agreedPanelLabel(panel)], {
          frameAnchor: "top-left",
          dx: -marginLeft,
          dy: -marginTop + 4,
          textAnchor: "start",
          lineAnchor: "top",
          fontWeight: 700,
          fill: "var(--color-ink)",
        }),
      ],
    },
    {
      id: `agreed-price-${panel.island.toLowerCase()}`,
      title: `${panel.region} pre-agreed prices and the daily price at ${place(panel)}`,
      summary: agreedPriceSummary(chart, panel),
    },
  );
}

const cell = (value: number | null) =>
  value === null ? NO_DATA : money.format(value);

/** One row per island and month. A month with no band says why, never zero. */
export function agreedPriceTable(chart: AgreedPriceChart): {
  headers: string[];
  rows: string[][];
} {
  return {
    headers: [
      "Month",
      "Low end ($/MWh)",
      "Typical pre-agreed price ($/MWh)",
      "High end ($/MWh)",
      "Average daily wholesale price ($/MWh)",
      "Highest daily average ($/MWh)",
      "Days above high end",
      "Days below low end",
      "Days with prices",
    ],
    rows: chart.panels.flatMap((panel) =>
      panel.months.map((m) => {
        const gap = m.status === "few_deals" ? FEW_CONTRACTS : NO_DATA;
        const contractPrice = (value: number | null) =>
          m.status === "ok" ? cell(value) : gap;
        return [
          `${panel.region}, ${m.label}`,
          contractPrice(m.p10),
          contractPrice(m.p50),
          contractPrice(m.p90),
          cell(m.meanOfMeans),
          cell(m.highest),
          m.status === "ok" ? String(m.above) : gap,
          m.status === "ok" ? String(m.below) : gap,
          String(m.days),
        ];
      }),
    ),
  };
}
