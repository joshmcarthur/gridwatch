import type {
  FuelCategory,
  SectionState,
  SiteDay,
  SiteDayNarrative,
  SiteEpisode,
  SiteIndex,
  SiteIndexDay,
  SiteWeekNarrative,
} from "@gridwatch/publisher/site-contract";
import { episodeHeadline } from "@gridwatch/publisher/story/episode-copy.ts";
import {
  FUEL_LABELS,
  type StackFuel,
} from "@gridwatch/publisher/story/generation-mix.ts";
import {
  clockLabeller12,
  zonedAt,
} from "@gridwatch/publisher/story/period-clock.ts";
import {
  centsPerKwh,
  placeName,
} from "@gridwatch/publisher/story/price-regions.ts";

const energyFormat = new Intl.NumberFormat("en-NZ", {
  maximumFractionDigits: 0,
});
/** Daily mean prices this far apart still count as close. */
const CLOSE_DOLLARS = 10;
/** Daily mean prices this far apart or more are far apart. */
const APART_DOLLARS = 50;

export type HeadlineSource = {
  generation: {
    state: SectionState;
    totals: {
      primary_megawatt_hours: number;
      battery_megawatt_hours: number;
    } | null;
    daily: Array<{ fuel: FuelCategory; megawatt_hours: number }>;
  };
  prices: {
    state: SectionState;
    nodes: Array<{
      price_region: string;
      daily: { mean_price: number | null };
    }>;
  };
};

export type DayStat = {
  id: string;
  label: string;
  href: string;
  value: string;
};

export type DayHeadline = {
  sentence: string;
  stats: DayStat[];
};

export function dailyPath(date: string): string {
  const parsed = Temporal.PlainDate.from(date);
  const month = String(parsed.month).padStart(2, "0");
  const day = String(parsed.day).padStart(2, "0");
  return `/${parsed.year}/${month}/${day}/`;
}

export function mapPath(date: string): string {
  return `${dailyPath(date)}#map`;
}

export function dateFromParams(
  year: string,
  month: string,
  day: string,
): string {
  return Temporal.PlainDate.from(`${year}-${month}-${day}`).toString();
}

export function dailyStaticPaths(index: SiteIndex): Array<{
  params: { year: string; month: string; day: string };
}> {
  return index.days.map((entry) => {
    const [year, month, day] = entry.date.split("-");
    if (!year || !month || !day) {
      throw new Error(`Index day ${entry.date} is not YYYY-MM-DD`);
    }
    return { params: { year, month, day } };
  });
}

export function neighbouringDays(
  index: SiteIndex,
  date: string,
): { previous: SiteIndexDay | null; next: SiteIndexDay | null } {
  const at = index.days.findIndex((entry) => entry.date === date);
  if (at < 0) throw new Error(`No site day ${date} in the index`);
  return {
    previous: index.days[at - 1] ?? null,
    next: index.days[at + 1] ?? null,
  };
}

export function mixJsonPath(date: string): string {
  return `${dailyPath(date)}mix.json`;
}

function hasPublishedMix(state: SectionState): boolean {
  switch (state) {
    case "complete":
    case "incomplete":
      return true;
    case "missing":
      return false;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

/** Other index days whose generation mix can be drawn. */
export function mixCompareDays(index: SiteIndex, date: string): SiteIndexDay[] {
  return index.days.filter(
    (entry) =>
      entry.date !== date && hasPublishedMix(entry.sections.generation),
  );
}

/** Previous mix day if there is one, otherwise the next mix day. */
export function defaultMixCompareDay(
  index: SiteIndex,
  date: string,
): SiteIndexDay | null {
  const options = mixCompareDays(index, date);
  const earlier = options.filter((entry) => entry.date < date);
  return earlier.at(-1) ?? options[0] ?? null;
}

export function monthGroups(
  index: SiteIndex,
): Array<{ key: string; label: string; days: SiteIndexDay[] }> {
  const groups: Array<{ key: string; label: string; days: SiteIndexDay[] }> =
    [];
  for (const entry of index.days) {
    const parsed = Temporal.PlainDate.from(entry.date);
    const key = `${parsed.year}-${String(parsed.month).padStart(2, "0")}`;
    const last = groups.at(-1);
    if (last && last.key === key) {
      last.days.push(entry);
      continue;
    }
    groups.push({
      key,
      label: parsed.toLocaleString("en-NZ", { month: "long", year: "numeric" }),
      days: [entry],
    });
  }
  return groups;
}

export function dayHeadline(day: HeadlineSource): DayHeadline {
  const fuel = topFuelLabel(day);
  const places = meanPrices(day);
  const means = places.map((place) => place.price);
  const agreement = islandAgreement(means);
  return {
    sentence: kindOfDay(day, fuel, agreement),
    stats: [
      powerStat(day),
      priceStat(day, places, agreement),
      islandsStat(day, agreement),
    ],
  };
}

/**
 * Opening sentence for a daily page and the homepage latest update.
 * An episode line leads when the day has one. Quiet days use the history
 * lead, then the kind-of-day sentence.
 */
export function pageLead(
  day: HeadlineSource & {
    periods: Array<{ period: number; start_utc: string }>;
    episodes?: { items: SiteEpisode[] };
  },
  quietLead: string | null,
): string {
  const first = day.episodes?.items[0];
  if (first !== undefined) return episodeHeadline(first, day);
  return quietLead ?? dayHeadline(day).sentence;
}

export type GapSource = Pick<SiteDay, "complete" | "periods"> & {
  generation: { state: SectionState; missing_periods: number[] };
  prices: { state: SectionState; missing_periods: number[] };
};

/**
 * One line naming what an incomplete day is missing, as clock ranges. Null for a
 * complete day. It sits beside the map rather than leading the page: most gaps are a
 * half-hour or two of prices.
 */
export function gapNote(day: GapSource): string | null {
  if (day.complete) return null;
  const ranges = (periods: number[]) => clockRanges(day, periods);
  const missing: string[] = [];
  const absent: string[] = [];
  if (day.prices.state === "missing") absent.push("wholesale prices");
  else if (day.prices.missing_periods.length > 0) {
    missing.push(`wholesale prices for ${ranges(day.prices.missing_periods)}`);
  }
  if (day.generation.state === "missing") absent.push("generation numbers");
  else if (day.generation.missing_periods.length > 0) {
    missing.push(
      `generation numbers for ${ranges(day.generation.missing_periods)}`,
    );
  }
  const parts: string[] = [];
  if (missing.length > 0) {
    parts.push(`The market files have no ${joinAnd(missing)}.`);
  }
  if (absent.length > 0) {
    const what = joinAnd(absent);
    parts.push(
      `${what.charAt(0).toUpperCase()}${what.slice(1)} for this day aren't in the files yet.`,
    );
  }
  return parts.length > 0
    ? parts.join(" ")
    : "Some of the market files for this day are incomplete.";
}

export type TotalsSource = Pick<SiteDay, "sankey"> & {
  generation: {
    state: SectionState;
    totals: { primary_megawatt_hours: number } | null;
  };
};

/**
 * The day's totals in one or two sentences: what was generated, and what the
 * cable sent and what arrived. It replaces the stat cards. Null when there is nothing to say.
 */
export function totalsSentence(day: TotalsSource): string | null {
  const parts: string[] = [];
  const totals = day.generation.totals;
  if (day.generation.state !== "missing" && totals) {
    parts.push(
      `The two islands generated ${energyFormat.format(totals.primary_megawatt_hours)} MWh over the day.`,
    );
  }
  const islands = day.sankey?.islands ?? [];
  const sender = islands.find(
    (island) => (island.hvdc_import_megawatt_hours ?? 0) < 0,
  );
  const receiver = islands.find((island) => island !== sender);
  const sent = sender?.hvdc_import_megawatt_hours ?? null;
  if (sender && sent !== null) {
    const name = sender.island === "SI" ? "South Island" : "North Island";
    const direction = sender.island === "SI" ? "north" : "south";
    const arrived = receiver?.hvdc_import_megawatt_hours ?? null;
    parts.push(
      arrived !== null && arrived > 0
        ? `The ${name} sent ${energyFormat.format(-sent)} MWh ${direction} on the cable, and ${energyFormat.format(arrived)} MWh arrived.`
        : `The ${name} sent ${energyFormat.format(-sent)} MWh ${direction} on the cable.`,
    );
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

export const ZONE_REGION: Record<string, string> = {
  UNI: "Upper North Island",
  LSI: "Lower South Island",
};
/** A temperature this far from the normal, in degrees, is worth a sentence. */
const TEMPERATURE_SENTENCE_DEGREES = 2;
/** A wind speed or weekly rain this far from the normal, in percent, is worth a sentence. */
const WEATHER_SENTENCE_PERCENT = 30;
const ISLAND_NAMES = { NI: "North Island", SI: "South Island" } as const;
/** The rain points that get a sentence, north first, and how the page names the place. */
const RAIN_PLACES: ReadonlyArray<[string, string]> = [
  ["taupo", "near Taupō"],
  ["pukaki", "near Aoraki"],
];
const weekdayName = new Intl.DateTimeFormat("en-NZ", {
  weekday: "long",
  timeZone: "UTC",
});
const monthName = new Intl.DateTimeFormat("en-NZ", {
  month: "long",
  timeZone: "UTC",
});

/** A day's average in cents per kWh. Near zero and below zero are said in words. */
const averageCents = (dollarsPerMwh: number) =>
  dollarsPerMwh < 0
    ? "below zero"
    : dollarsPerMwh < 0.5
      ? "less than 0.1c"
      : centsPerKwh(dollarsPerMwh);

/**
 * One paragraph that sets the agreed contract price of each island beside the day's
 * average price at its reference node. The day's average is the time-weighted mean
 * in `prices`. An island is left out when it has no price or no average. Null when
 * no island is left.
 */
export function agreedPriceSentence(
  day: Pick<SiteDay, "agreed_prices" | "prices">,
): string | null {
  const section = day.agreed_prices;
  if (!section || section.state === "missing") return null;
  const islands: string[] = [];
  for (const row of section.islands) {
    const region = ZONE_REGION[row.zone_code];
    const { p10_price: low, p50_price: typical, p90_price: high } = row;
    const average = day.prices.nodes.find(
      (node) => node.point_of_connection === row.point_of_connection,
    )?.daily.mean_price;
    if (
      !region ||
      !row.enough_trades ||
      low === null ||
      typical === null ||
      high === null ||
      average === null ||
      average === undefined
    )
      continue;
    const band =
      average < low
        ? "lower than nine in ten pre-agreed prices"
        : average > high
          ? "higher than nine in ten pre-agreed prices"
          : "inside the range of most pre-agreed prices";
    islands.push(
      `In the ${region} the typical pre-agreed price was about ${centsPerKwh(typical)} per kWh, and the wholesale price at ${placeName(row.point_of_connection)} averaged ${averageCents(average)} on this day, ${band}.`,
    );
  }
  const first = section.islands[0];
  if (islands.length === 0 || !first) return null;
  const month = monthName.format(new Date(`${first.delivery_month}T00:00:00Z`));
  return [
    `Before ${month} began, buyers and sellers agreed prices for future electricity through contracts that cover every half-hour of the month.`,
    ...islands,
  ].join(" ");
}

/** The row with the largest absolute value. The first wins a tie. */
const farthest = <T>(rows: T[], value: (row: T) => number | null): T | null =>
  rows.reduce<T | null>(
    (pick, row) =>
      pick === null || Math.abs(value(row) ?? 0) > Math.abs(value(pick) ?? 0)
        ? row
        : pick,
    null,
  );

/**
 * Weather facts set beside grid load, wind output and rain (ADR-0014 amendment #274). Each
 * sentence puts two facts side by side and never says why. Empty when the day has no weather,
 * or when no pair is far enough from normal and complete. A temperature shows only with the
 * demand of its island, and a wind speed only with wind output, so a weather fact never shows
 * alone. Weekly rain at each rain point shows alone. A temperature counts when it is
 * `TEMPERATURE_SENTENCE_DEGREES` or more from normal, and a wind speed or weekly rain when it is
 * `WEATHER_SENTENCE_PERCENT` or more. A row with `inputs_complete` false shows nothing. The
 * normal is the month of the day, and the usual is the same weekday (demand) or the last four
 * weeks (wind farms). The page says demand, never grid load or consumption.
 */
export function weatherSentences(
  day: Pick<SiteDay, "trading_date" | "weather">,
): string[] {
  const weather = day.weather;
  if (!weather || weather.state === "missing") return [];
  const date = new Date(`${day.trading_date}T00:00:00Z`);
  const weekday = weekdayName.format(date);
  const month = monthName.format(date);
  const sentences: string[] = [];

  for (const island of ["NI", "SI"] as const) {
    const demand = weather.grid_load.find((row) => row.island === island);
    if (!demand?.inputs_complete) continue;
    const pick = farthest(
      weather.temperature.filter(
        (row) => row.island === island && row.inputs_complete,
      ),
      (row) => row.difference_celsius,
    );
    const celsius = pick?.celsius;
    const difference = pick?.difference_celsius;
    if (
      !pick ||
      celsius == null ||
      difference == null ||
      Math.abs(difference) < TEMPERATURE_SENTENCE_DEGREES
    )
      continue;
    const percent = demand.difference_percent;
    if (percent === null) continue;
    const degrees = Math.round(Math.abs(difference));
    const warmth = difference < 0 ? "colder" : "warmer";
    const whole = Math.round(Math.abs(percent));
    const demandPart =
      whole === 0
        ? `was about the same as a usual ${weekday}`
        : `ran ${whole}% ${percent < 0 ? "below" : "above"} a usual ${weekday}`;
    sentences.push(
      `${pick.name} averaged ${celsius.toFixed(1)} °C on ${weekday}, about ${degrees} °C ${warmth} than a normal ${month} day. ${ISLAND_NAMES[island]} demand ${demandPart}.`,
    );
  }

  const output = weather.wind_generation;
  if (output?.inputs_complete && output.difference_percent !== null) {
    const pick = farthest(
      weather.wind.filter((row) => row.inputs_complete),
      (row) => row.difference_percent,
    );
    const speed = pick?.kilometres_per_hour;
    const wind = pick?.difference_percent;
    if (
      pick &&
      speed != null &&
      wind != null &&
      Math.abs(wind) >= WEATHER_SENTENCE_PERCENT
    ) {
      const generated = Math.round(Math.abs(output.difference_percent));
      const outputPart =
        generated === 0
          ? "generated about as much electricity as on a usual day"
          : `generated ${generated}% ${output.difference_percent < 0 ? "less" : "more"} electricity than on a usual day`;
      sentences.push(
        `At wind-turbine height over ${pick.name}, the wind averaged ${Math.round(speed)} km/h on ${weekday}, ${Math.round(Math.abs(wind))}% ${wind < 0 ? "below" : "above"} a normal ${month} day. Wind farms across New Zealand ${outputPart}.`,
      );
    }
  }

  for (const [id, place] of RAIN_PLACES) {
    const row = weather.rain_week.find((item) => item.point_id === id);
    if (!row?.inputs_complete || row.days !== 7) continue;
    const { millimetres, difference_percent: percent } = row;
    if (
      millimetres === null ||
      percent === null ||
      Math.abs(percent) < WEATHER_SENTENCE_PERCENT
    )
      continue;
    const rain =
      millimetres === 0
        ? "No rain fell"
        : Math.round(millimetres) === 0
          ? "Almost no rain fell"
          : `About ${Math.round(millimetres)} mm of rain fell`;
    sentences.push(
      `${rain} ${place} in the 7 days to ${weekday}, ${Math.round(Math.abs(percent))}% ${percent < 0 ? "less" : "more"} than in a normal ${month} week.`,
    );
  }
  return sentences;
}

/** Trading periods as clock ranges, for example `3:00pm to 3:30pm and 7:00pm to 8:00pm`. */
function clockRanges(day: Pick<SiteDay, "periods">, periods: number[]): string {
  const label = clockLabeller12(day);
  const indexOf = (period: number) =>
    day.periods.findIndex((item) => item.period === period);
  const startOf = (index: number) => {
    const period = day.periods[index];
    return period ? label(zonedAt(period.start_utc)) : "";
  };
  const endOf = (index: number) => {
    const next = day.periods[index + 1];
    if (next) return label(zonedAt(next.start_utc));
    const period = day.periods[index];
    return period ? label(zonedAt(period.start_utc).add({ minutes: 30 })) : "";
  };
  const indexes = [...new Set(periods.map(indexOf))]
    .filter((index) => index !== -1)
    .sort((a, b) => a - b);
  const runs: Array<[number, number]> = [];
  for (const index of indexes) {
    const last = runs.at(-1);
    if (last && index === last[1] + 1) last[1] = index;
    else runs.push([index, index]);
  }
  return joinAnd(runs.map(([from, to]) => `${startOf(from)} to ${endOf(to)}`));
}

function joinAnd(parts: string[]): string {
  if (parts.length < 2) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function kindOfDay(
  day: HeadlineSource,
  fuel: string | null,
  agreement: IslandAgreement | null,
): string {
  const genMissing =
    day.generation.state === "missing" || day.generation.totals === null;
  const priceMissing = day.prices.state === "missing" || agreement === null;
  if (genMissing && priceMissing) {
    return "Generation and wholesale prices for this day are missing.";
  }
  const fuelClause = fuel ? `${fuel} generated the most electricity` : null;
  const priceClause = agreementPhrase(agreement);
  const parts = [fuelClause, priceClause].filter(
    (part): part is string => part !== null,
  );
  if (parts.length === 0) {
    if (day.generation.state === "incomplete") {
      return "Generation numbers for this day are incomplete.";
    }
    return "Wholesale prices for this day are incomplete.";
  }
  const joined =
    parts.length === 1
      ? `${capitalize(parts[0])}.`
      : `${parts[0]}, and ${parts[1]}.`;
  if (day.generation.state === "incomplete" && fuelClause) {
    return `Incomplete generation numbers. ${capitalize(joined)}`;
  }
  if (day.prices.state === "incomplete" && priceClause && !fuelClause) {
    return `Incomplete wholesale prices. ${capitalize(joined)}`;
  }
  return capitalize(joined);
}

function powerStat(day: HeadlineSource): DayStat {
  const totals = day.generation.totals;
  const value =
    day.generation.state === "missing" || totals === null
      ? "No numbers yet"
      : `${energyFormat.format(totals.primary_megawatt_hours)} MWh`;
  return {
    id: "power",
    label: "Electricity generated",
    href: "#word-megawatt-hour",
    value,
  };
}

function priceStat(
  day: HeadlineSource,
  places: PlacePrice[],
  agreement: IslandAgreement | null,
): DayStat {
  const means = places.map((place) => place.price);
  let value = "No numbers yet";
  if (means.length === 1) {
    value = `${centsPerKwh(means[0] ?? 0)} per kWh`;
  } else if (means.length > 1 && agreement === "close") {
    const typical = means.reduce((sum, price) => sum + price, 0) / means.length;
    value = `${centsPerKwh(typical)} per kWh`;
  } else if (means.length > 1) {
    const sorted = [...places].sort((a, b) => a.price - b.price);
    const low = sorted[0];
    const high = sorted[sorted.length - 1];
    if (low && high) {
      value = `${centsPerKwh(low.price)} (${low.place}) to ${centsPerKwh(high.price)} (${high.place}) per kWh`;
    }
  }
  return {
    id: "price",
    label: "Average wholesale price",
    href: "#word-wholesale-price",
    value:
      day.prices.state === "missing" && means.length === 0
        ? "No numbers yet"
        : value,
  };
}

function islandsStat(
  day: HeadlineSource,
  agreement: IslandAgreement | null,
): DayStat {
  const value =
    day.prices.state === "missing" || agreement === null
      ? "No numbers yet"
      : agreement === "close"
        ? "Stayed close"
        : agreement === "differed"
          ? "Differed"
          : "Far apart";
  return {
    id: "islands",
    label: "The three places",
    href: "#word-places",
    value,
  };
}

type IslandAgreement = "close" | "differed" | "apart";

function islandAgreement(means: number[]): IslandAgreement | null {
  if (means.length === 0) return null;
  if (means.length === 1) return "close";
  const range = Math.max(...means) - Math.min(...means);
  if (range < CLOSE_DOLLARS) return "close";
  if (range < APART_DOLLARS) return "differed";
  return "apart";
}

function agreementPhrase(agreement: IslandAgreement | null): string | null {
  switch (agreement) {
    case "close":
      return "wholesale prices stayed close across Ōtāhuhu, Haywards and Benmore";
    case "differed":
      return "wholesale prices differed across Ōtāhuhu, Haywards and Benmore";
    case "apart":
      return "wholesale prices were far apart across Ōtāhuhu, Haywards and Benmore";
    default:
      return null;
  }
}

function topFuelLabel(day: HeadlineSource): string | null {
  if (day.generation.state === "missing" || day.generation.totals === null) {
    return null;
  }
  const sums = new Map<string, number>();
  for (const row of day.generation.daily) {
    if (row.fuel === "battery") continue;
    sums.set(row.fuel, (sums.get(row.fuel) ?? 0) + row.megawatt_hours);
  }
  let best: { fuel: string; mwh: number } | null = null;
  for (const [fuel, mwh] of sums) {
    if (!best || mwh > best.mwh) best = { fuel, mwh };
  }
  if (!best || best.mwh <= 0) return null;
  return FUEL_LABELS[best.fuel as StackFuel] ?? best.fuel;
}

type PlacePrice = { place: string; price: number };

function meanPrices(day: HeadlineSource): PlacePrice[] {
  if (day.prices.state === "missing") return [];
  return day.prices.nodes.flatMap((node) =>
    typeof node.daily.mean_price === "number"
      ? [
          {
            place: placeName(node.price_region),
            price: node.daily.mean_price,
          },
        ]
      : [],
  );
}

function capitalize(text: string): string {
  if (text.length === 0) return text;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** The list under "What this was written from" for a day write-up (ADR-0030). */
export function daySources(narrative: SiteDayNarrative): string[] {
  const sources: string[] = [];
  if (narrative.moments.length > 0) {
    const moments = narrative.moments
      .map((moment) => `${moment.title} (${moment.when})`)
      .join(", ");
    sources.push(`The day's moments: ${moments}.`);
  }
  sources.push(
    narrative.cable
      ? "The day's totals: the electricity generated, and what the cable sent and what arrived."
      : "The electricity generated over the day.",
  );
  sources.push(
    "Each fuel's share of the day, and the half-hour wholesale prices at Ōtāhuhu, Haywards and Benmore at each moment.",
  );
  if (narrative.reserve) {
    sources.push("The highest half-hour reserve price in the North Island.");
  }
  if (narrative.incomplete) {
    sources.push(
      "Some of this day's files are incomplete, and the model was told so.",
    );
  }
  return sources;
}

/** Overnight, or the morning, afternoon or evening, from a UTC start. */
function partOfDayAt(
  startUtc: string,
): "overnight" | "morning" | "afternoon" | "evening" {
  const hour = zonedAt(startUtc).hour;
  if (hour < 6) return "overnight";
  if (hour < 12) return "morning";
  if (hour < 17) return "afternoon";
  return "evening";
}

/** The link from the day write-up to an event's full write-up, and its disclosure title. */
export function eventLinkLabels(startUtc: string): {
  link: string;
  summary: string;
} {
  const part = partOfDayAt(startUtc);
  return part === "overnight"
    ? {
        link: "Read the full write-up of the night",
        summary: "What happened overnight",
      }
    : {
        link: `Read the full write-up of the ${part}`,
        summary: `What happened in the ${part}`,
      };
}

/** "15 to 21 November", or "28 October to 3 November" across a month. */
function dateRange(from: string, to: string): string {
  const start = Temporal.PlainDate.from(from);
  const end = Temporal.PlainDate.from(to);
  const month = (date: Temporal.PlainDate) =>
    date.toLocaleString("en-NZ", { month: "long" });
  return start.month === end.month
    ? `${start.day} to ${end.day} ${month(end)}`
    : `${start.day} ${month(start)} to ${end.day} ${month(end)}`;
}

/** The list under "What this was written from" for the "This week" paragraph. */
export function weekSources(week: SiteWeekNarrative): string[] {
  const sources = [
    `The days from ${dateRange(week.from, week.to)}: each day's headline, its three largest fuels, its average prices at Ōtāhuhu and Benmore, its highest price, and any unusual stretches.`,
  ];
  if (week.incomplete_days.length > 0) {
    const days = week.incomplete_days
      .map((date) =>
        Temporal.PlainDate.from(date).toLocaleString("en-NZ", {
          day: "numeric",
          month: "long",
        }),
      )
      .join(", ");
    sources.push(
      `Some files for ${days} are incomplete, and the model was told so.`,
    );
  }
  return sources;
}

/**
 * The hourly weather as a table for "Charts and tables for this day": one row for each hour of
 * the NZ day (23, 24 or 25) and one column for each weather point, with the point's own
 * question and unit in the header. The same numbers the lane strips and map tags draw. Null
 * when the day has no hourly weather, or its hours do not match its half-hours.
 */
export function weatherHourTable(
  day: Pick<SiteDay, "periods" | "weather">,
): { headers: string[]; rows: string[][] } | null {
  const hourly = day.weather?.hourly ?? [];
  const hours = day.periods.length / 2;
  if (
    !Number.isInteger(hours) ||
    hourly.length === 0 ||
    hourly.some((point) => point.temperature_celsius.length !== hours)
  )
    return null;
  const label = clockLabeller12(day);
  const column = (point: (typeof hourly)[number]) => {
    switch (point.question) {
      case "temperature":
        return {
          header: `${point.name}, °C`,
          values: point.temperature_celsius,
          digits: 1,
        };
      case "wind":
        return {
          header: `${point.name} wind, km/h`,
          values: point.wind_kilometres_per_hour,
          digits: 0,
        };
      case "rain":
        return {
          header: `${point.name} rain, mm`,
          values: point.rain_millimetres,
          digits: 1,
        };
      case "solar":
        return {
          header: `${point.name} sun, W/m²`,
          values: point.sun_watts_per_square_metre,
          digits: 0,
        };
    }
  };
  const columns = hourly.map(column);
  return {
    headers: ["Hour starting", ...columns.map((item) => item.header)],
    rows: Array.from({ length: hours }, (_, hour) => [
      label(zonedAt(day.periods[2 * hour]?.start_utc ?? "")),
      ...columns.map((item) => {
        const value = item.values[hour] ?? null;
        return value === null ? "no data" : value.toFixed(item.digits);
      }),
    ]),
  };
}
