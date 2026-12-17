import type { WeatherHourly } from "@gridwatch/publisher/site-contract";

/**
 * Weather tags in the sea around the day map. Each tag shows the value of one weather point
 * for the slider's half-hour and joins its point with a thin leader line. The tags sit in two
 * columns where the map has open sea: the Tasman Sea west of the North Island, and the
 * Pacific south east of the South Island. The coast runs north east to south west, so these
 * are the only two places with room (a test checks that no tag touches land).
 */

export const TAG_HEIGHT = 25;
const TAG_GAP = 6;
const MARGIN = 8;
const WEST_TOP = 34;
const EAST_TOP = 322;
/** A point south of this line gets a tag in the south east sea. */
const SOUTH_LINE = 300;

export interface WeatherTag {
  id: string;
  /** "Auckland", or "Manawatū wind" for a point that is not a temperature point. */
  label: string;
  question: WeatherHourly["question"];
  /** The point on the map. */
  px: number;
  py: number;
  /** The tag box. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Where the leader meets the box. */
  lx: number;
  ly: number;
  /** One text for each hour of the day, ready to print. */
  values: string[];
}

/** The text for one hour. Rain and sun say so when there is none. */
export function weatherValueText(
  question: WeatherHourly["question"],
  value: number | null,
): string {
  if (value === null) return "no data";
  switch (question) {
    case "temperature":
      return `${value.toFixed(1)} °C`;
    case "wind":
      return `${Math.round(value)} km/h`;
    case "rain":
      return value === 0 ? "dry" : `${value.toFixed(1)} mm`;
    case "solar":
      return value === 0 ? "night" : `${Math.round(value)} W/m²`;
  }
}

function valuesOf(point: WeatherHourly): Array<number | null> {
  switch (point.question) {
    case "temperature":
      return point.temperature_celsius;
    case "wind":
      return point.wind_kilometres_per_hour;
    case "rain":
      return point.rain_millimetres;
    case "solar":
      return point.sun_watts_per_square_metre;
  }
}

/** Rough text width in map units, for the box. */
const textWidth = (text: string) => Math.ceil(text.length * 5.2) + 10;

/**
 * Place a tag for each point. `periodCount` guards the hours: a day whose hours do not match
 * its half-hours gets no tags, as on the lanes.
 */
export function weatherTags(
  hourly: WeatherHourly[],
  periodCount: number,
  project: (lon: number, lat: number) => [number, number],
  mapWidth: number,
): WeatherTag[] {
  const hours = periodCount / 2;
  if (
    !Number.isInteger(hours) ||
    hourly.length === 0 ||
    hourly.some((point) => point.temperature_celsius.length !== hours)
  )
    return [];
  const items = hourly
    .map((point) => {
      const [px, py] = project(point.longitude, point.latitude);
      const label =
        point.question === "temperature"
          ? point.name
          : `${point.name} ${point.question === "solar" ? "sun" : point.question}`;
      const values = valuesOf(point).map((value) =>
        weatherValueText(point.question, value),
      );
      return { point, px, py, label, values };
    })
    .sort((a, b) => a.py - b.py);
  const west = items.filter((item) => item.py < SOUTH_LINE);
  const east = items.filter((item) => item.py >= SOUTH_LINE);
  const place = (
    item: (typeof items)[number],
    column: "west" | "east",
    row: number,
  ): WeatherTag => {
    const w = Math.max(textWidth(item.label), ...item.values.map(textWidth));
    const y =
      (column === "west" ? WEST_TOP : EAST_TOP) + row * (TAG_HEIGHT + TAG_GAP);
    const x = column === "west" ? MARGIN : mapWidth - MARGIN - w;
    return {
      id: item.point.point_id,
      label: item.label,
      question: item.point.question,
      px: item.px,
      py: item.py,
      x,
      y,
      w,
      h: TAG_HEIGHT,
      lx: column === "west" ? x + w : x,
      ly: y + TAG_HEIGHT / 2,
      values: item.values,
    };
  };
  return [
    ...west.map((item, row) => place(item, "west", row)),
    ...east.map((item, row) => place(item, "east", row)),
  ];
}

const escapeXml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The tags as SVG for a period. The client changes each `[data-weather-value]` text. */
export function weatherTagsSvg(tags: WeatherTag[], period: number): string {
  if (tags.length === 0) return "";
  const hour = Math.floor((period - 1) / 2);
  const body = tags
    .map(
      (tag) =>
        `<g data-weather-tag="${escapeXml(tag.id)}"><line x1="${tag.lx.toFixed(1)}" y1="${tag.ly.toFixed(1)}" x2="${tag.px.toFixed(1)}" y2="${tag.py.toFixed(1)}" class="wtag-leader"/><circle cx="${tag.px.toFixed(1)}" cy="${tag.py.toFixed(1)}" r="2.6" class="wtag-point"/><rect x="${tag.x.toFixed(1)}" y="${tag.y.toFixed(1)}" width="${tag.w}" height="${tag.h}" rx="4" class="wtag-box"/><text x="${(tag.x + 5).toFixed(1)}" y="${(tag.y + 10).toFixed(1)}" class="wtag-name">${escapeXml(tag.label)}</text><text x="${(tag.x + 5).toFixed(1)}" y="${(tag.y + 21).toFixed(1)}" class="wtag-value" data-weather-value>${escapeXml(tag.values[hour] ?? "")}</text></g>`,
    )
    .join("");
  return `<g class="weather-tags" data-weather-tags aria-hidden="true">${body}</g>`;
}
