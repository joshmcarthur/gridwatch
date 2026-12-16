# weather_hourly fixture

`archive.json` is one real Open-Meteo response, with no change. It holds the nine points of `publisher/src/weather-points.ts`, in GMT, for the UTC dates 2026-09-25 to 2026-09-27. That covers the NZ dates 2026-09-26 (24 hours) and 2026-09-27 (DST start, 23 hours).

Source URL, fetched anonymously with `curl --compressed` on 2026-12-16:

<https://archive-api.open-meteo.com/v1/archive?latitude=-36.85,-41.29,-43.53,-40.33,-41.26,-46.1,-43.8,-38.95,-37.55&longitude=174.76,174.78,172.64,175.8,174.62,169.05,170.05,176,175.45&start_date=2026-09-25&end_date=2026-09-27&hourly=temperature_2m,wind_speed_100m,precipitation,shortwave_radiation&models=era5&timezone=GMT>

Weather data by Open-Meteo.com (CC BY 4.0). Contains modified Copernicus Climate Change Service information 2026. The tests change copies of this file in memory to make null hours and invalid files.
