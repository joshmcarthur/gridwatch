import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  SiteEpisode,
  SiteIndex,
} from "@gridwatch/publisher/site-contract";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  agreedPriceSentence,
  dailyPath,
  dailyStaticPaths,
  dateFromParams,
  dayHeadline,
  defaultMixCompareDay,
  gapNote,
  type HeadlineSource,
  mapPath,
  mixCompareDays,
  mixJsonPath,
  monthGroups,
  neighbouringDays,
  pageLead,
  totalsSentence,
} from "./daily-page.ts";
import { loadSiteDay, loadSiteIndex } from "./site-data.ts";

const previousDataRoot = process.env.DATA_ROOT;
let dataRoot: string;

beforeEach(async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "gw-daily-page-"));
  process.env.DATA_ROOT = dataRoot;
});

afterEach(async () => {
  if (previousDataRoot === undefined) delete process.env.DATA_ROOT;
  else process.env.DATA_ROOT = previousDataRoot;
  await rm(dataRoot, { recursive: true, force: true });
});

const threeDayIndex: SiteIndex = {
  contract_version: 1,
  days: [
    {
      date: "2026-09-26",
      path: "days/2026-09-26.json",
      complete: true,
      sections: { generation: "complete", prices: "complete" },
      export_sha256: "a",
    },
    {
      date: "2026-09-27",
      path: "days/2026-09-27.json",
      complete: false,
      sections: { generation: "complete", prices: "incomplete" },
      export_sha256: "b",
    },
    {
      date: "2026-10-01",
      path: "days/2026-10-01.json",
      complete: true,
      sections: { generation: "complete", prices: "complete" },
      export_sha256: "c",
    },
  ],
  latest_complete: {},
  latest_complete_sections: { generation: "2026-10-01", prices: "2026-10-01" },
};

test("dailyPath is a trailing-slash YYYY/MM/DD route", () => {
  expect(dailyPath("2026-09-27")).toBe("/2026/09/27/");
});

test("mapPath is the map section of the daily page", () => {
  expect(mapPath("2026-09-27")).toBe("/2026/09/27/#map");
});

test("dateFromParams round-trips a padded calendar date", () => {
  expect(dateFromParams("2026", "09", "27")).toBe("2026-09-27");
});

test("dateFromParams throws when the date is not a calendar date", () => {
  expect(() => dateFromParams("2026", "13", "40")).toThrow();
});

test("dailyStaticPaths emits one params object per index day", () => {
  expect(dailyStaticPaths(threeDayIndex)).toEqual([
    { params: { year: "2026", month: "09", day: "26" } },
    { params: { year: "2026", month: "09", day: "27" } },
    { params: { year: "2026", month: "10", day: "01" } },
  ]);
});

test("neighbouringDays returns the previous and next index days", () => {
  expect(neighbouringDays(threeDayIndex, "2026-09-27")).toEqual({
    previous: threeDayIndex.days[0],
    next: threeDayIndex.days[2],
  });
});

test("neighbouringDays is empty at each end of the index", () => {
  expect(neighbouringDays(threeDayIndex, "2026-09-26").previous).toBeNull();
  expect(neighbouringDays(threeDayIndex, "2026-10-01").next).toBeNull();
});

test("monthGroups lists days under en-NZ month headings", () => {
  const groups = monthGroups(threeDayIndex);
  expect(groups.map((group) => group.key)).toEqual(["2026-09", "2026-10"]);
  expect(groups.map((group) => group.label)).toEqual([
    "September 2026",
    "October 2026",
  ]);
  expect(groups[0]?.days.map((day) => day.date)).toEqual([
    "2026-09-26",
    "2026-09-27",
  ]);
});

test("fixture days build a path for each committed sample", () => {
  const index = loadSiteIndex();
  expect(dailyStaticPaths(index)).toEqual([
    { params: { year: "2026", month: "07", day: "27" } },
    { params: { year: "2026", month: "09", day: "26" } },
    { params: { year: "2026", month: "09", day: "27" } },
    { params: { year: "2026", month: "10", day: "29" } },
  ]);
  const day = loadSiteDay("2026-09-27");
  expect(day.trading_date).toBe("2026-09-27");
  expect(day.complete).toBe(true);
});

test("headline names the kind of day without a unit lecture", () => {
  const headline = dayHeadline(loadSiteDay("2026-09-27"));
  expect(headline.sentence).toBe(
    "Hydro generated the most electricity, and wholesale prices were far apart across Ōtāhuhu, Haywards and Benmore.",
  );
  expect(headline.sentence).not.toMatch(/kilowatt/);
  expect(headline.sentence).not.toMatch(/household bill/);
  expect(headline.sentence).not.toMatch(/cable/);
  expect(headline.sentence).not.toMatch(/\bEMI\b/);
  expect(headline.sentence).not.toMatch(/\bOTA2201\b/);
  expect(headline.stats).toEqual([
    {
      id: "power",
      label: "Electricity generated",
      href: "#word-megawatt-hour",
      value: "108,910 MWh",
    },
    {
      id: "price",
      label: "Average wholesale price",
      href: "#word-wholesale-price",
      value: "2.0c (Benmore) to 7.3c (Ōtāhuhu) per kWh",
    },
    {
      id: "islands",
      label: "The three places",
      href: "#word-places",
      value: "Far apart",
    },
  ]);
});

test("gapNote is omitted for a complete day", () => {
  expect(gapNote(loadSiteDay("2026-09-27"))).toBeNull();
});

test("gapNote names missing half-hours as merged clock ranges", () => {
  const day = loadSiteDay("2026-10-29");
  const note = gapNote({
    ...day,
    complete: false,
    prices: {
      ...day.prices,
      state: "incomplete",
      missing_periods: [31, 32, 40],
    },
  });
  expect(note).toBe(
    "The market files have no wholesale prices for 3:00pm to 4:00pm and 7:30pm to 8:00pm.",
  );
});

test("gapNote says when a whole section is not in the files yet", () => {
  const day = loadSiteDay("2026-10-29");
  const note = gapNote({
    ...day,
    complete: false,
    generation: { ...day.generation, state: "missing", missing_periods: [] },
    prices: { ...day.prices, state: "incomplete", missing_periods: [48] },
  });
  expect(note).toBe(
    "The market files have no wholesale prices for 11:30pm to 12:00am. Generation numbers for this day aren't in the files yet.",
  );
});

test("gapNote falls back to one plain line when no half-hour is named", () => {
  const day = loadSiteDay("2026-10-29");
  expect(gapNote({ ...day, complete: false })).toBe(
    "Some of the market files for this day are incomplete.",
  );
});

test("headline falls back when generation or prices are missing", () => {
  const day: HeadlineSource = {
    generation: { state: "missing", totals: null, daily: [] },
    prices: { state: "missing", nodes: [] },
  };
  const headline = dayHeadline(day);
  expect(headline.sentence).toMatch(
    /generation and wholesale prices for this day are missing/i,
  );
  expect(headline.stats.map((stat) => stat.value)).toEqual([
    "No numbers yet",
    "No numbers yet",
    "No numbers yet",
  ]);
});

test("close sample prices use one typical figure", () => {
  const day: HeadlineSource = {
    generation: {
      state: "complete",
      totals: { primary_megawatt_hours: 1000, battery_megawatt_hours: 0 },
      daily: [
        { fuel: "hydro", megawatt_hours: 800 },
        { fuel: "wind", megawatt_hours: 200 },
      ],
    },
    prices: {
      state: "complete",
      nodes: [
        { price_region: "upper_north_island", daily: { mean_price: 51 } },
        { price_region: "lower_north_island", daily: { mean_price: 50 } },
        { price_region: "south_island", daily: { mean_price: 49 } },
      ],
    },
  };
  const headline = dayHeadline(day);
  expect(headline.sentence).toBe(
    "Hydro generated the most electricity, and wholesale prices stayed close across Ōtāhuhu, Haywards and Benmore.",
  );
  expect(headline.stats[1]?.value).toBe("5.0c per kWh");
  expect(headline.stats[2]?.value).toBe("Stayed close");
});

test("a wide gap between places is far apart, not differed", () => {
  const day: HeadlineSource = {
    generation: {
      state: "complete",
      totals: { primary_megawatt_hours: 1000, battery_megawatt_hours: 0 },
      daily: [{ fuel: "gas", megawatt_hours: 1000 }],
    },
    prices: {
      state: "complete",
      nodes: [
        { price_region: "upper_north_island", daily: { mean_price: 200 } },
        { price_region: "south_island", daily: { mean_price: 40 } },
      ],
    },
  };
  const headline = dayHeadline(day);
  expect(headline.sentence).toMatch(/far apart/);
  expect(headline.stats[2]?.value).toBe("Far apart");
  expect(headline.sentence).not.toMatch(/islands/);
});

const CLOCK_PERIODS = [
  { period: 1, start_utc: "2026-05-31T12:00:00Z" },
  { period: 2, start_utc: "2026-05-31T12:30:00Z" },
  { period: 33, start_utc: "2026-06-01T04:00:00Z" },
  { period: 38, start_utc: "2026-06-01T06:30:00Z" },
  { period: 41, start_utc: "2026-06-02T20:00:00Z" },
  { period: 45, start_utc: "2026-06-02T22:00:00Z" },
];

const hydroClose: HeadlineSource = {
  generation: {
    state: "complete",
    totals: { primary_megawatt_hours: 1000, battery_megawatt_hours: 0 },
    daily: [
      { fuel: "hydro", megawatt_hours: 800 },
      { fuel: "wind", megawatt_hours: 200 },
    ],
  },
  prices: {
    state: "complete",
    nodes: [
      { price_region: "upper_north_island", daily: { mean_price: 51 } },
      { price_region: "lower_north_island", daily: { mean_price: 50 } },
      { price_region: "south_island", daily: { mean_price: 49 } },
    ],
  },
};

const otahuhuHigh: SiteEpisode = {
  episode_id: "e1",
  seed_observation_id: "o1",
  start_utc: "2026-06-01T04:00:00Z",
  end_utc: "2026-06-01T06:30:00Z",
  start_trading_period: 33,
  end_trading_period: 38,
  member_count: 1,
  observation_types: ["price_high"],
  islands: ["NI"],
  severity: 1,
  highlights: [
    {
      observation_type: "price_high",
      point_of_connection: "OTA2201",
      pair_from: null,
      pair_to: null,
      island: "NI",
      measured_value: 410,
      baseline_value: 80,
    },
  ],
};

test("pageLead uses the first episode line when the day has episodes", () => {
  expect(
    pageLead(
      {
        ...hydroClose,
        periods: CLOCK_PERIODS,
        episodes: { items: [otahuhuHigh] },
      },
      "Wholesale prices were among the highest.",
    ),
  ).toBe(
    "From 4:00pm to 6:30pm, wholesale prices at Ōtāhuhu reached 41c per kWh, up from about 8.0c on recent days.",
  );
});

test("two consecutive days with different episodes get different ledes", () => {
  const saturday = pageLead(
    {
      ...hydroClose,
      periods: CLOCK_PERIODS,
      episodes: { items: [otahuhuHigh] },
    },
    null,
  );
  const sunday = pageLead(
    {
      ...hydroClose,
      periods: CLOCK_PERIODS,
      episodes: {
        items: [
          {
            ...otahuhuHigh,
            episode_id: "e2",
            start_utc: "2026-06-02T20:00:00Z",
            end_utc: "2026-06-02T22:00:00Z",
            observation_types: ["price_low"],
            islands: ["SI"],
            highlights: [
              {
                observation_type: "price_low",
                point_of_connection: "BEN2201",
                pair_from: null,
                pair_to: null,
                island: "SI",
                measured_value: 5,
                baseline_value: 40,
              },
            ],
          },
        ],
      },
    },
    null,
  );
  expect(saturday).not.toBe(sunday);
  expect(saturday).toMatch(/Ōtāhuhu reached 41c/);
  expect(sunday).toMatch(/Benmore fell to 0.5c/);
});

test("a quiet day uses the history lead, then the kind of day", () => {
  const quiet = {
    ...hydroClose,
    periods: CLOCK_PERIODS,
    episodes: { items: [] },
  };
  expect(pageLead(quiet, "Wholesale prices were among the highest.")).toBe(
    "Wholesale prices were among the highest.",
  );
  expect(pageLead(quiet, null)).toBe(
    "Hydro generated the most electricity, and wholesale prices stayed close across Ōtāhuhu, Haywards and Benmore.",
  );
});

test("a missing episode list does not invent a stretch", () => {
  const missing = { ...hydroClose, periods: CLOCK_PERIODS };
  expect(
    pageLead(missing, "None of the day's main figures was far from normal."),
  ).toBe("None of the day's main figures was far from normal.");
});

test("mixJsonPath sits next to the daily page", () => {
  expect(mixJsonPath("2026-09-26")).toBe("/2026/09/26/mix.json");
});

test("mixCompareDays skips this day and missing generation", () => {
  const index = {
    ...threeDayIndex,
    days: [
      ...threeDayIndex.days,
      {
        date: "2026-09-28",
        path: "days/2026-09-28.json",
        complete: false,
        sections: {
          generation: "missing" as const,
          prices: "missing" as const,
        },
        export_sha256: "d",
      },
    ],
  };
  const days = mixCompareDays(index, "2026-09-27");
  expect(days.map((day) => day.date)).toEqual(["2026-09-26", "2026-10-01"]);
});

test("defaultMixCompareDay prefers the previous mix day", () => {
  expect(defaultMixCompareDay(threeDayIndex, "2026-09-27")?.date).toBe(
    "2026-09-26",
  );
});

test("defaultMixCompareDay falls forward when no earlier mix day exists", () => {
  expect(defaultMixCompareDay(threeDayIndex, "2026-09-26")?.date).toBe(
    "2026-09-27",
  );
});

test("totalsSentence gives generation, then what the cable sent and what arrived", () => {
  const day = {
    generation: {
      state: "complete" as const,
      totals: { primary_megawatt_hours: 102764.4 },
    },
    sankey: {
      islands: [
        { island: "NI" as const, hvdc_import_megawatt_hours: 17888 },
        { island: "SI" as const, hvdc_import_megawatt_hours: -18733 },
      ],
    },
  } as unknown as Parameters<typeof totalsSentence>[0];
  expect(totalsSentence(day)).toBe(
    "The two islands generated 102,764 MWh over the day. The South Island sent 18,733 MWh north on the cable, and 17,888 MWh arrived.",
  );
  const noCable = { ...day, sankey: undefined } as typeof day;
  expect(totalsSentence(noCable)).toBe(
    "The two islands generated 102,764 MWh over the day.",
  );
});

type AgreedDay = Parameters<typeof agreedPriceSentence>[0];

const agreedRow = (
  island: "NI" | "SI",
  month: string,
  [p10, p50, p90]: [number, number, number],
  enough = true,
) => ({
  island,
  zone_code: island === "NI" ? "UNI" : "LSI",
  point_of_connection: island === "NI" ? "OTA2201" : "BEN2201",
  delivery_month: month,
  enough_trades: enough,
  p10_price: enough ? p10 : null,
  p50_price: enough ? p50 : null,
  p90_price: enough ? p90 : null,
});

/** A day with only what `agreedPriceSentence` reads: the agreed prices and the two averages. */
function agreedDay(
  rows: ReturnType<typeof agreedRow>[],
  averages: { OTA2201: number | null; BEN2201: number | null },
  state: "complete" | "missing" = "complete",
): AgreedDay {
  return {
    agreed_prices: { state, islands: rows },
    prices: {
      nodes: Object.entries(averages).map(([poc, mean]) => ({
        point_of_connection: poc,
        daily: { mean_price: mean },
      })),
    },
  } as unknown as AgreedDay;
}

test("agreedPriceSentence says a day inside the range of pre-agreed prices on both islands", () => {
  const day = agreedDay(
    [
      agreedRow("NI", "2026-08-01", [65, 104, 144]),
      agreedRow("SI", "2026-08-01", [49, 90, 133]),
    ],
    { OTA2201: 128.73, BEN2201: 93.82 },
  );
  expect(agreedPriceSentence(day)).toBe(
    "Before August began, buyers and sellers agreed prices for future electricity through contracts that cover every half-hour of the month. In the Upper North Island the typical pre-agreed price was about 10c per kWh, and the wholesale price at Ōtāhuhu averaged 13c on this day, inside the range of most pre-agreed prices. In the Lower South Island the typical pre-agreed price was about 9.0c per kWh, and the wholesale price at Benmore averaged 9.4c on this day, inside the range of most pre-agreed prices.",
  );
});

test("agreedPriceSentence gives each island its own outcome, above and below", () => {
  const day = agreedDay(
    [
      agreedRow("NI", "2026-07-01", [89.25, 138.55, 185]),
      agreedRow("SI", "2026-07-01", [77.42, 123.2, 165.44]),
    ],
    { OTA2201: 248.67, BEN2201: 70.6 },
  );
  expect(agreedPriceSentence(day)).toBe(
    "Before July began, buyers and sellers agreed prices for future electricity through contracts that cover every half-hour of the month. In the Upper North Island the typical pre-agreed price was about 14c per kWh, and the wholesale price at Ōtāhuhu averaged 25c on this day, higher than nine in ten pre-agreed prices. In the Lower South Island the typical pre-agreed price was about 12c per kWh, and the wholesale price at Benmore averaged 7.1c on this day, lower than nine in ten pre-agreed prices.",
  );
});

test("agreedPriceSentence says both islands were below", () => {
  const day = agreedDay(
    [
      agreedRow("NI", "2026-09-01", [53, 71.65, 98.85]),
      agreedRow("SI", "2026-09-01", [41.48, 58, 94.24]),
    ],
    { OTA2201: 20, BEN2201: 10 },
  );
  expect(agreedPriceSentence(day)).toBe(
    "Before September began, buyers and sellers agreed prices for future electricity through contracts that cover every half-hour of the month. In the Upper North Island the typical pre-agreed price was about 7.2c per kWh, and the wholesale price at Ōtāhuhu averaged 2.0c on this day, lower than nine in ten pre-agreed prices. In the Lower South Island the typical pre-agreed price was about 5.8c per kWh, and the wholesale price at Benmore averaged 1.0c on this day, lower than nine in ten pre-agreed prices.",
  );
});

test("agreedPriceSentence is null, never an empty string, when there is nothing to say", () => {
  const rows = [
    agreedRow("NI", "2026-08-01", [65, 104, 144]),
    agreedRow("SI", "2026-08-01", [49, 90, 133]),
  ];
  const averages = { OTA2201: 100, BEN2201: 90 };
  expect(
    agreedPriceSentence({ prices: agreedDay(rows, averages).prices }),
  ).toBeNull();
  expect(agreedPriceSentence(agreedDay([], averages, "missing"))).toBeNull();
  expect(
    agreedPriceSentence(
      agreedDay(
        [
          agreedRow("NI", "2026-08-01", [0, 0, 0], false),
          agreedRow("SI", "2026-08-01", [0, 0, 0], false),
        ],
        averages,
      ),
    ),
  ).toBeNull();
  expect(
    agreedPriceSentence(agreedDay(rows, { OTA2201: null, BEN2201: null })),
  ).toBeNull();
});

test("agreedPriceSentence uses the same form when only the South Island has a price", () => {
  const day = agreedDay(
    [
      agreedRow("NI", "2026-08-01", [0, 0, 0], false),
      agreedRow("SI", "2026-08-01", [49, 90, 133]),
    ],
    { OTA2201: 100, BEN2201: 93.82 },
  );
  expect(agreedPriceSentence(day)).toBe(
    "Before August began, buyers and sellers agreed prices for future electricity through contracts that cover every half-hour of the month. In the Lower South Island the typical pre-agreed price was about 9.0c per kWh, and the wholesale price at Benmore averaged 9.4c on this day, inside the range of most pre-agreed prices.",
  );
});

test("agreedPriceSentence writes less than 0.1c for an average near zero", () => {
  const day = agreedDay([agreedRow("NI", "2025-12-01", [57, 77.5, 137])], {
    OTA2201: 0.01,
    BEN2201: null,
  });
  expect(agreedPriceSentence(day)).toContain(
    "averaged less than 0.1c on this day",
  );
});

test("agreedPriceSentence says below zero for a negative average", () => {
  const day = agreedDay([agreedRow("NI", "2025-12-01", [57, 77.5, 137])], {
    OTA2201: -0.3,
    BEN2201: null,
  });
  expect(agreedPriceSentence(day)).toContain("averaged below zero on this day");
});
