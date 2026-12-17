import { readFileSync } from "node:fs";
import type { WeatherHourly } from "@gridwatch/publisher/site-contract";
import { expect, test } from "vitest";
import { MAP_WIDTH, makeProjector } from "./nodal-map.ts";
import {
  weatherTags,
  weatherTagsSvg,
  weatherValueText,
} from "./weather-tags.ts";

const coastline = JSON.parse(
  readFileSync("site/src/data/nz-coastline.json", "utf8"),
);
const { project, landPaths } = makeProjector(coastline);

const POINTS: Array<
  [string, string, WeatherHourly["question"], number, number]
> = [
  ["auckland", "Auckland", "temperature", -36.85, 174.76],
  ["wellington", "Wellington", "temperature", -41.29, 174.78],
  ["christchurch", "Christchurch", "temperature", -43.53, 172.64],
  ["manawatu", "Manawatū", "wind", -40.33, 175.8],
  ["makara", "Mākara", "wind", -41.26, 174.62],
  ["southland", "Southland", "wind", -46.1, 169.05],
  ["pukaki", "Pukaki / Aoraki", "rain", -43.8, 170.05],
  ["taupo", "Taupō", "rain", -38.95, 176.0],
  ["waikato", "Waikato", "solar", -37.55, 175.45],
];

const hourly: WeatherHourly[] = POINTS.map(
  ([point_id, name, question, latitude, longitude]) => ({
    point_id,
    name,
    question,
    latitude,
    longitude,
    temperature_celsius: [10, 12],
    wind_kilometres_per_hour: [20, 41.6],
    rain_millimetres: [0, 1.25],
    sun_watts_per_square_metre: [0, 300],
  }),
);

/** The coast as polygons of [x, y] points, from the SVG paths the map draws. */
const rings = landPaths.map((d) =>
  [...d.matchAll(/[ML]([\d.]+),([\d.]+)/g)].map(
    (m) => [Number(m[1]), Number(m[2])] as [number, number],
  ),
);

function inside(x: number, y: number, ring: Array<[number, number]>): boolean {
  let in_ = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as [number, number];
    const [xj, yj] = ring[j] as [number, number];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
      in_ = !in_;
  }
  return in_;
}

test("no weather tag touches land, so the tags stay in the sea", () => {
  const tags = weatherTags(hourly, 4, project, MAP_WIDTH);
  expect(tags).toHaveLength(9);
  for (const tag of tags) {
    for (let x = tag.x; x <= tag.x + tag.w; x += 2)
      for (let y = tag.y; y <= tag.y + tag.h; y += 2)
        for (const ring of rings)
          expect(inside(x, y, ring), `${tag.id} at ${x},${y}`).toBe(false);
    // A coast point inside the box would also mean land under the tag.
    for (const ring of rings)
      for (const [x, y] of ring)
        expect(
          x >= tag.x && x <= tag.x + tag.w && y >= tag.y && y <= tag.y + tag.h,
          `${tag.id} covers coast at ${x},${y}`,
        ).toBe(false);
    expect(tag.x).toBeGreaterThanOrEqual(0);
    expect(tag.x + tag.w).toBeLessThanOrEqual(MAP_WIDTH);
  }
});

test("tags do not overlap each other", () => {
  const tags = weatherTags(hourly, 4, project, MAP_WIDTH);
  for (const a of tags)
    for (const b of tags)
      if (a !== b)
        expect(
          a.x < b.x + b.w &&
            b.x < a.x + a.w &&
            a.y < b.y + b.h &&
            b.y < a.y + a.h,
          `${a.id} overlaps ${b.id}`,
        ).toBe(false);
});

test("the tag text is the point's own question for the period's hour", () => {
  const tags = weatherTags(hourly, 4, project, MAP_WIDTH);
  const text = (id: string, hour: number) =>
    tags.find((tag) => tag.id === id)?.values[hour];
  expect(text("auckland", 1)).toBe("12.0 °C");
  expect(text("manawatu", 1)).toBe("42 km/h");
  expect(text("pukaki", 0)).toBe("dry");
  expect(text("pukaki", 1)).toBe("1.3 mm");
  expect(text("waikato", 0)).toBe("night");
  expect(tags.find((tag) => tag.id === "manawatu")?.label).toBe(
    "Manawatū wind",
  );
  // Period 3 is the second hour, so the SVG prints that hour's text.
  expect(weatherTagsSvg(tags, 3)).toContain(">12.0 °C<");
  expect(weatherTagsSvg(tags, 2)).toContain(">10.0 °C<");
});

test("a day whose hours do not match its half-hours gets no tags", () => {
  expect(weatherTags(hourly, 6, project, MAP_WIDTH)).toEqual([]);
  expect(weatherTags(hourly, 5, project, MAP_WIDTH)).toEqual([]);
  expect(weatherTags([], 4, project, MAP_WIDTH)).toEqual([]);
  expect(weatherTagsSvg([], 1)).toBe("");
});

test("a missing value says so and never prints zero", () => {
  expect(weatherValueText("temperature", null)).toBe("no data");
  expect(weatherValueText("rain", 0)).toBe("dry");
});
