import { demandDeviation } from "./gold/demand-deviation.ts";
import { energyBalance } from "./gold/energy-balance.ts";
import { episodeRanking } from "./gold/episode-ranking.ts";
import { episodes } from "./gold/episodes.ts";
import { generation } from "./gold/generation.ts";
import {
  fuelGenerationChange,
  plantGenerationChange,
} from "./gold/generation-change.ts";
import { gridLoad } from "./gold/grid-load.ts";
import { hedgePrices } from "./gold/hedge-prices.ts";
import { hvdc } from "./gold/hvdc.ts";
import { priceAnomaly } from "./gold/price-anomaly.ts";
import { priceSeparation } from "./gold/price-separation.ts";
import { prices } from "./gold/prices.ts";
import { reservePriceAnomaly } from "./gold/reserve-price-anomaly.ts";
import { reserves } from "./gold/reserves.ts";
import { weather, weatherRainWeek } from "./gold/weather.ts";
import { publishClearedOffers } from "./silver/cleared-offers.ts";
import type {
  PartitionKey,
  PublishResult,
  VersionColumn,
} from "./silver/common.ts";
import type { CompletenessView } from "./silver/completeness.ts";
import { publishDispatchEnergyPrices } from "./silver/dispatch-energy-prices.ts";
import { publishDispatchReservePrices } from "./silver/dispatch-reserve-prices.ts";
import {
  entityWantedVersions,
  publishEntityMappings,
} from "./silver/entity-mappings.ts";
import { publishGenerationFleet } from "./silver/generation-fleet.ts";
import { publishGenerationMd } from "./silver/generation-md.ts";
import { publishHedgeDisclosures } from "./silver/hedge-disclosures.ts";
import { publishHvdcFlows } from "./silver/hvdc-flows.ts";
import { publishNetworkSupplyPoints } from "./silver/network-supply-points.ts";
import { publishNodalPricesAndVolumes } from "./silver/nodal-prices-and-volumes.ts";
import { publishWeatherHourly } from "./silver/weather-hourly.ts";
import { publishWeatherNormals } from "./silver/weather-normals.ts";

export interface PublisherDataset {
  /** The dataset ID. It is the same in the manifest, the bronze folder and the silver folder. */
  id: string;
  /** The partition folder is `<partitionKey>=YYYY-MM-DD`. */
  partitionKey: PartitionKey;
  /** The directory that holds this dataset's partitions. Default: the silver directory. A gold table holds them in gold (ADR-0011). */
  partitionRoot?(dirs: { silverDir: string; goldDir: string }): string;
  /**
   * The silver folder that holds the partitions, when it differs from `id`. The entity mappings
   * write several tables, and the runner reads the first.
   */
  table?: string;
  /**
   * The column that holds the input version of a silver row. Default `bronze_sha256`. A dataset
   * with no bronze file of its own uses a fingerprint of its silver inputs.
   */
  versionColumn?: VersionColumn;
  /**
   * True when the date is complete only if every trading period is present.
   * The count is 46, 48 or 50, from `periodsInTradingDate` (ADR-0010).
   * Snapshots and entity mappings leave this unset.
   */
  countsTradingPeriods?: boolean;
  /**
   * The version each date should hold, from silver and, for a gold table that reads gold, from
   * `goldDir`. Default: the manifest (bronze).
   */
  wantedVersions?(
    silverDir: string,
    completeness: CompletenessView,
    goldDir: string,
  ): Promise<Map<string, string>>;
  /** Publish the partition of one date. */
  publish(options: {
    bronzeDir: string;
    silverDir: string;
    goldDir: string;
    /** This run's completeness rows. Gold reads them (ADR-0010). Silver ignores them. */
    completeness: CompletenessView;
    date: string;
  }): Promise<PublishResult>;
}

/**
 * The datasets the runner publishes. A new silver dataset adds one entry here and one in
 * `collector/src/datasets.ts`. A gold table adds one entry after silver, and after any gold
 * table it reads (ADR-0011).
 */
export const datasets: PublisherDataset[] = [
  {
    id: "dispatch_energy_prices",
    partitionKey: "trading_date",
    countsTradingPeriods: true,
    publish: publishDispatchEnergyPrices,
  },
  {
    id: "dispatch_reserve_prices",
    partitionKey: "trading_date",
    countsTradingPeriods: true,
    publish: publishDispatchReservePrices,
  },
  {
    id: "nodal_prices_and_volumes",
    partitionKey: "trading_date",
    countsTradingPeriods: true,
    publish: publishNodalPricesAndVolumes,
  },
  {
    id: "cleared_offers",
    partitionKey: "trading_date",
    countsTradingPeriods: true,
    publish: publishClearedOffers,
  },
  {
    id: "generation_md",
    partitionKey: "trading_date",
    countsTradingPeriods: true,
    publish: publishGenerationMd,
  },
  {
    id: "hvdc_flows",
    partitionKey: "trading_date",
    countsTradingPeriods: true,
    publish: publishHvdcFlows,
  },
  {
    // No countsTradingPeriods: silver has no trading_period column (ADR-0033).
    id: "weather_hourly",
    partitionKey: "trading_date",
    publish: publishWeatherHourly,
  },
  {
    id: "network_supply_points",
    partitionKey: "snapshot_date",
    publish: publishNetworkSupplyPoints,
  },
  {
    id: "generation_fleet",
    partitionKey: "snapshot_date",
    publish: publishGenerationFleet,
  },
  {
    id: "hedge_disclosures",
    partitionKey: "snapshot_date",
    publish: publishHedgeDisclosures,
  },
  {
    id: "weather_normals",
    partitionKey: "snapshot_date",
    publish: publishWeatherNormals,
  },
  // Last: it reads the silver of the datasets above (ADR-0008).
  {
    id: "entity_mappings",
    table: "entity_points_of_connection",
    versionColumn: "inputs_sha256",
    partitionKey: "trading_date",
    wantedVersions: entityWantedVersions,
    publish: ({ silverDir, date }) =>
      publishEntityMappings({ silverDir, date }),
  },
  // Gold runs after silver in the same run (ADR-0011). Registry order is the DAG.
  generation,
  prices,
  reserves,
  hvdc,
  gridLoad,
  // After the gold tables it reads: generation, HVDC and grid load (ADR-0011).
  energyBalance,
  // After gold_prices: the detector reads price_periods (ADR-0019).
  priceAnomaly,
  // After gold_price_anomaly: the detector reads price_spreads (ADR-0019).
  priceSeparation,
  // After gold_reserves: the detector reads reserve_by_class_island_period (ADR-0019).
  reservePriceAnomaly,
  // After gold_generation: plant and fuel generation-change detectors (ADR-0019).
  plantGenerationChange,
  fuelGenerationChange,
  // After gold_grid_load: demand-deviation reads grid_load_period.
  demandDeviation,
  // After the detectors it reads: grouping of observations (ADR-0021).
  episodes,
  // After gold_episodes: scores and ranks episodes against 90 days of history.
  episodeRanking,
  // After gold_prices: the dates come from price_daily_summary.
  hedgePrices,
  // Weather: reads silver weather_hourly and the normals snapshot. Nothing in the episode chain reads it.
  weather,
  // After gold_weather: the week of rain reads weather_by_point_day.
  weatherRainWeek,
];
