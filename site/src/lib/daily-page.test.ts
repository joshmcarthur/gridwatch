import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  SiteEpisode,
  SiteIndex,
  WeatherSection,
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
  weatherHourTable,
  weatherSentences,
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

/** The measured section for Sunday 26 July 2026 (real gold, no new API call). */
const measured = (): WeatherSection => ({
  state: "complete",
  missing_periods: [],
  analysis_version: 1,
  inputs_sha256: "sha",
  silver_tables: [],
  gold_tables: [],
  datasets: [],
  temperature: [
    ["auckland", "Auckland", "NI", 10.35, 12.06, -1.7],
    ["wellington", "Wellington", "NI", 7.16, 9.97, -2.81],
    ["christchurch", "Christchurch", "SI", 2.57, 6.4, -3.83],
  ].map(([point_id, name, island, celsius, normal, difference]) => ({
    point_id: String(point_id),
    name: String(name),
    island: island === "NI" ? "NI" : "SI",
    celsius: Number(celsius),
    normal_celsius: Number(normal),
    difference_celsius: Number(difference),
    inputs_complete: true,
  })),
  wind: [
    ["manawatu", "Manawatū", 9.67, 22.67, -57.35],
    ["makara", "Mākara", 24.29, 33.98, -28.53],
    ["southland", "Southland", 18.77, 18.42, 1.91],
  ].map(([point_id, name, speed, normal, difference]) => ({
    point_id: String(point_id),
    name: String(name),
    kilometres_per_hour: Number(speed),
    normal_kilometres_per_hour: Number(normal),
    difference_percent: Number(difference),
    inputs_complete: true,
  })),
  rain_week: [
    ["pukaki", "Pukaki / Aoraki", 69.8, 47.79, 46.05],
    ["taupo", "Taupō", 29.2, 33.29, -12.3],
  ].map(([point_id, name, millimetres, normal, difference]) => ({
    point_id: String(point_id),
    name: String(name),
    days: 7,
    millimetres: Number(millimetres),
    normal_millimetres: Number(normal),
    difference_percent: Number(difference),
    inputs_complete: true,
  })),
  grid_load: [
    {
      island: "NI",
      megawatt_hours: 80038.593,
      usual_megawatt_hours: 67361.365,
      difference_percent: 18.82,
      inputs_complete: true,
    },
    {
      island: "SI",
      megawatt_hours: 44855.475,
      usual_megawatt_hours: 40507.15,
      difference_percent: 10.73,
      inputs_complete: true,
    },
  ],
  wind_generation: {
    megawatt_hours: 5587.518,
    usual_megawatt_hours: 11496.924,
    difference_percent: -51.4,
    inputs_complete: true,
  },
});

const weatherDay = (weather?: WeatherSection) => ({
  trading_date: "2026-07-26",
  weather,
});

/** The measured section with every weather fact under its threshold. */
const quiet = (): WeatherSection => {
  const section = measured();
  for (const row of section.temperature) row.difference_celsius = -0.5;
  for (const row of section.wind) row.difference_percent = -10;
  for (const row of section.rain_week) row.difference_percent = 5;
  return section;
};

test("weatherSentences pairs each weather fact with its grid or wind fact, for 26 July", () => {
  expect(weatherSentences(weatherDay(measured()))).toEqual([
    "Wellington averaged 7.2 °C on Sunday, about 3 °C colder than a normal July day. North Island demand ran 19% above a usual Sunday.",
    "Christchurch averaged 2.6 °C on Sunday, about 4 °C colder than a normal July day. South Island demand ran 11% above a usual Sunday.",
    "At wind-turbine height over Manawatū, the wind averaged 10 km/h on Sunday, 57% below a normal July day. Wind farms across New Zealand generated 51% less electricity than on a usual day.",
    "About 70 mm of rain fell near Aoraki in the 7 days to Sunday, 46% more than in a normal July week.",
  ]);
});

test("weatherSentences picks the wind point farthest from normal, above or below", () => {
  const section = measured();
  const southland = section.wind.find((r) => r.point_id === "southland");
  if (southland) {
    southland.kilometres_per_hour = 40.4;
    southland.difference_percent = 119.3;
  }
  expect(weatherSentences(weatherDay(section))[2]).toBe(
    "At wind-turbine height over Southland, the wind averaged 40 km/h on Sunday, 119% above a normal July day. Wind farms across New Zealand generated 51% less electricity than on a usual day.",
  );
});

test("weatherSentences shows a temperature at 2 °C and not under it, each island alone", () => {
  const christchurch = (difference: number) => {
    const section = quiet();
    const row = section.temperature.find((r) => r.point_id === "christchurch");
    if (row) row.difference_celsius = difference;
    return weatherSentences(weatherDay(section)).join(" ");
  };
  expect(christchurch(-1.99)).not.toContain("Christchurch");
  expect(christchurch(-2)).toContain("Christchurch averaged 2.6 °C");
});

test("weatherSentences shows wind at 30% and not under it", () => {
  const manawatu = (difference: number) => {
    const section = quiet();
    const row = section.wind.find((r) => r.point_id === "manawatu");
    if (row) row.difference_percent = difference;
    return weatherSentences(weatherDay(section)).join(" ");
  };
  expect(manawatu(-29.9)).not.toContain("Manawatū");
  expect(manawatu(-30)).toContain("over Manawatū");
});

test("weatherSentences shows weekly rain at 30% and not under it, by place", () => {
  const rain = (point: string, difference: number) => {
    const section = quiet();
    const row = section.rain_week.find((r) => r.point_id === point);
    if (row) row.difference_percent = difference;
    return weatherSentences(weatherDay(section)).join(" ");
  };
  // Taupō at -12% gives none, and Aoraki, as measured, still does.
  const section = measured();
  const sentences = weatherSentences(weatherDay(section)).join(" ");
  expect(sentences).not.toContain("Taupō");
  expect(sentences).toContain("near Aoraki");
  expect(rain("taupo", -29.9)).not.toContain("Taupō");
  expect(rain("taupo", -30)).toContain("29 mm of rain fell near Taupō");
  expect(rain("pukaki", 29.9)).not.toContain("Aoraki");
});

test("weatherSentences gives nothing when the section is absent or missing", () => {
  expect(weatherSentences(weatherDay())).toEqual([]);
  expect(
    weatherSentences(weatherDay({ ...measured(), state: "missing" })),
  ).toEqual([]);
});

test("weatherSentences skips a flagged row and never shows a weather fact alone", () => {
  const christchurchSentence = (edit: (section: WeatherSection) => void) => {
    const section = measured();
    edit(section);
    return weatherSentences(weatherDay(section)).join(" ");
  };
  expect(
    christchurchSentence((section) => {
      const row = section.temperature.find(
        (r) => r.point_id === "christchurch",
      );
      if (row) row.inputs_complete = false;
    }),
  ).not.toContain("Christchurch");
  // Christchurch is complete, but the South Island demand row is not.
  expect(
    christchurchSentence((section) => {
      const row = section.grid_load.find((r) => r.island === "SI");
      if (row) row.inputs_complete = false;
    }),
  ).not.toContain("Christchurch");
  // The North Island pair stays.
  expect(
    christchurchSentence((section) => {
      const row = section.grid_load.find((r) => r.island === "SI");
      if (row) row.inputs_complete = false;
    }),
  ).toContain("Wellington averaged");
  expect(
    christchurchSentence((section) => {
      if (section.wind_generation)
        section.wind_generation.inputs_complete = false;
    }),
  ).not.toContain("Manawatū");
});

test("weatherSentences says about the same for a flat demand, and warmer for a warm day", () => {
  const section = measured();
  const si = section.grid_load.find((r) => r.island === "SI");
  if (si) si.difference_percent = 0.4;
  const christchurch = section.temperature.find(
    (r) => r.point_id === "christchurch",
  );
  if (christchurch) {
    christchurch.celsius = 9;
    christchurch.difference_celsius = 2.5;
  }
  const sentences = weatherSentences(weatherDay(section));
  expect(sentences[1]).toBe(
    "Christchurch averaged 9.0 °C on Sunday, about 3 °C warmer than a normal July day. South Island demand was about the same as a usual Sunday.",
  );
});

test("weatherSentences writes below for lower demand, more for higher wind output and less for drier rain", () => {
  const section = measured();
  const ni = section.grid_load.find((r) => r.island === "NI");
  if (ni) ni.difference_percent = -3.2;
  if (section.wind_generation) section.wind_generation.difference_percent = 62;
  const taupo = section.rain_week.find((r) => r.point_id === "taupo");
  if (taupo) taupo.difference_percent = -40;
  const sentences = weatherSentences(weatherDay(section));
  expect(sentences[0]).toContain(
    "North Island demand ran 3% below a usual Sunday.",
  );
  expect(sentences[2]).toContain(
    "Wind farms across New Zealand generated 62% more electricity than on a usual day.",
  );
  expect(sentences[3]).toBe(
    "About 29 mm of rain fell near Taupō in the 7 days to Sunday, 40% less than in a normal July week.",
  );
});

test("weatherSentences skips a flagged wind or rain row, and a rain week of fewer than 7 days", () => {
  const edit = (change: (section: WeatherSection) => void) => {
    const section = measured();
    change(section);
    return weatherSentences(weatherDay(section)).join(" ");
  };
  // Manawatū is the farthest wind point. Flagged, it gives way to no sentence: Mākara is under 30%.
  expect(
    edit((section) => {
      const row = section.wind.find((r) => r.point_id === "manawatu");
      if (row) row.inputs_complete = false;
    }),
  ).not.toContain("wind averaged");
  expect(
    edit((section) => {
      const row = section.rain_week.find((r) => r.point_id === "pukaki");
      if (row) row.inputs_complete = false;
    }),
  ).not.toContain("Aoraki");
  expect(
    edit((section) => {
      const row = section.rain_week.find((r) => r.point_id === "pukaki");
      if (row) row.days = 6;
    }),
  ).not.toContain("Aoraki");
});

test("weatherSentences takes the weekday and month from the date, and handles a dry week", () => {
  const section = measured();
  if (section.wind_generation) section.wind_generation.difference_percent = 0.3;
  const taupo = section.rain_week.find((r) => r.point_id === "taupo");
  if (taupo) {
    taupo.millimetres = 0.3;
    taupo.difference_percent = -99;
  }
  const day = { trading_date: "2026-08-05", weather: section };
  const sentences = weatherSentences(day);
  expect(sentences[0]).toBe(
    "Wellington averaged 7.2 °C on Wednesday, about 3 °C colder than a normal August day. North Island demand ran 19% above a usual Wednesday.",
  );
  expect(sentences[2]).toBe(
    "At wind-turbine height over Manawatū, the wind averaged 10 km/h on Wednesday, 57% below a normal August day. Wind farms across New Zealand generated about as much electricity as on a usual day.",
  );
  expect(sentences[3]).toBe(
    "Almost no rain fell near Taupō in the 7 days to Wednesday, 99% less than in a normal August week.",
  );
  if (taupo) taupo.millimetres = 0;
  expect(weatherSentences(day)[3]).toMatch(/^No rain fell near Taupō/);
});

test("weatherSentences keeps the first point of an island when two are equally far from normal", () => {
  const section = measured();
  for (const row of section.temperature.filter((r) => r.island === "NI"))
    row.difference_celsius = -3;
  expect(weatherSentences(weatherDay(section))[0]).toMatch(
    /^Auckland averaged /,
  );
});

test("weatherSentences never says inflow, consumption, load, because or due to", () => {
  const warmer = measured();
  for (const row of warmer.temperature) row.difference_celsius = 3;
  for (const row of warmer.wind) row.difference_percent = 80;
  for (const row of warmer.grid_load) row.difference_percent = -6;
  if (warmer.wind_generation) warmer.wind_generation.difference_percent = 0.2;
  for (const row of warmer.rain_week) row.difference_percent = -40;
  const strings = [measured(), warmer].flatMap((section) =>
    weatherSentences(weatherDay(section)),
  );
  expect(strings).toHaveLength(9);
  for (const text of strings)
    expect(text).not.toMatch(/inflow|consumption|load|because|due to/i);
});

const tableDay = (hours: number) => ({
  periods: Array.from({ length: hours * 2 }, (_, i) => ({
    period: i + 1,
    start_utc: new Date(
      Date.UTC(2026, 6, 26, 12, 0) + i * 30 * 60 * 1000,
    ).toISOString(),
  })),
  weather: {
    hourly: [
      {
        point_id: "auckland",
        name: "Auckland",
        question: "temperature" as const,
        latitude: -36.85,
        longitude: 174.76,
        temperature_celsius: Array.from({ length: hours }, (_, i) => i + 0.25),
        wind_kilometres_per_hour: [],
        rain_millimetres: [],
        sun_watts_per_square_metre: [],
      },
      {
        point_id: "pukaki",
        name: "Pukaki / Aoraki",
        question: "rain" as const,
        latitude: -43.8,
        longitude: 170.05,
        temperature_celsius: Array.from({ length: hours }, () => 0),
        wind_kilometres_per_hour: [],
        rain_millimetres: Array.from({ length: hours }, (_, i) =>
          i === 1 ? null : 0.5,
        ),
        sun_watts_per_square_metre: [],
      },
    ],
  },
});

test("weatherHourTable has a row for each hour of the day and a column for each point", () => {
  // 25 hours is the day the clocks go back: 50 periods.
  const table = weatherHourTable(tableDay(25) as never);
  expect(table?.rows).toHaveLength(25);
  expect(table?.headers).toEqual([
    "Hour starting",
    "Auckland, °C",
    "Pukaki / Aoraki rain, mm",
  ]);
  expect(table?.rows[0]?.slice(1)).toEqual(["0.3", "0.5"]);
  // A gap is named, never printed as 0.
  expect(table?.rows[1]?.[2]).toBe("no data");
});

test("weatherHourTable is null when the hours do not match the half-hours", () => {
  const day = tableDay(24);
  expect(
    weatherHourTable({ ...day, periods: day.periods.slice(0, 46) } as never),
  ).toBeNull();
  expect(weatherHourTable({ periods: day.periods } as never)).toBeNull();
});
