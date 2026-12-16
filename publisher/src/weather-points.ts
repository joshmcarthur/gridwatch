/**
 * The nine weather points (ADR-0033, docs/sources.md section 12.3). Order matters: it is the
 * order of the points in the Open-Meteo request, so it is the order of the response array.
 * `latitude` and `longitude` are the requested point. Open-Meteo returns the grid cell it used.
 */
export type WeatherQuestion = "temperature" | "wind" | "rain" | "solar";

export type WeatherTie =
  | { island: "NI" | "SI" }
  | { pointsOfConnection: string[] }
  | { hmdSite: string };

export interface WeatherPoint {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  question: WeatherQuestion;
  tie: WeatherTie;
}

/**
 * The date this point list took effect. It is the snapshot date of the weather normals.
 * Change it when a point changes: a new point list is a new snapshot, and old snapshots keep
 * history correct. A test pins the points next to this date, so a change without a new date
 * fails in CI. A reader takes the newest snapshot on or before the day, else the oldest, as
 * for the fleet (ADR-0008), so days before this date still have a normal.
 */
export const WEATHER_POINTS_DATE = "2026-12-16";

/** The NZ dates of the normal: 1991 to 2020. */
export const WEATHER_NORMALS_PERIOD = {
  from: "1991-01-01",
  to: "2020-12-31",
} as const;

export const WEATHER_POINTS: readonly WeatherPoint[] = [
  {
    id: "auckland",
    name: "Auckland",
    latitude: -36.85,
    longitude: 174.76,
    question: "temperature",
    tie: { island: "NI" },
  },
  {
    id: "wellington",
    name: "Wellington",
    latitude: -41.29,
    longitude: 174.78,
    question: "temperature",
    tie: { island: "NI" },
  },
  {
    id: "christchurch",
    name: "Christchurch",
    latitude: -43.53,
    longitude: 172.64,
    question: "temperature",
    tie: { island: "SI" },
  },
  {
    id: "manawatu",
    name: "Manawatū",
    latitude: -40.33,
    longitude: 175.8,
    question: "wind",
    tie: {
      pointsOfConnection: [
        "TWC2201",
        "LTN0331",
        "BPE0331",
        "LTN2201",
        "WDV1101",
      ],
    },
  },
  {
    id: "makara",
    name: "Mākara",
    latitude: -41.26,
    longitude: 174.62,
    question: "wind",
    tie: { pointsOfConnection: ["WWD1102", "WWD1103", "WIL0331"] },
  },
  {
    id: "southland",
    name: "Southland",
    latitude: -46.1,
    longitude: 169.05,
    question: "wind",
    tie: { pointsOfConnection: ["KIW2201", "GOR0331", "NMA0331"] },
  },
  {
    id: "pukaki",
    name: "Pukaki / Aoraki",
    latitude: -43.8,
    longitude: 170.05,
    question: "rain",
    tie: { hmdSite: "PKI" },
  },
  {
    id: "taupo",
    name: "Taupō",
    latitude: -38.95,
    longitude: 176.0,
    question: "rain",
    tie: { hmdSite: "TPO" },
  },
  {
    id: "waikato",
    name: "Waikato",
    latitude: -37.55,
    longitude: 175.45,
    question: "solar",
    tie: { pointsOfConnection: ["WHU1101"] },
  },
];
