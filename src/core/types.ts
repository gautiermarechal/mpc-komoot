export type Activity = "hiking" | "running";

export type Coordinate = { lat: number; lon: number };

export type TrackPoint = Coordinate & { ele?: number };

export type Waypoint = TrackPoint & { name: string };

export type RouteStats = {
  distanceKm: number;
  elevationGainM?: number;
  elevationLossM?: number;
  source: string;
};

export type DaySummary = {
  day: number;
  fromName: string;
  toName: string;
  distanceKm: number;
  elevationGainM?: number;
  elevationLossM?: number;
};

export type Itinerary = {
  id: string;
  name: string;
  activity: Activity;
  prompt?: string;
  points: TrackPoint[];
  waypoints: Waypoint[];
  stats: RouteStats;
  days?: DaySummary[];
  warnings: string[];
  createdAt: string;
  updatedAt: string;
};

export type SavedItinerary = Itinerary & { gpx: string };

export type ItinerarySummary = {
  id: string;
  name: string;
  activity: Activity;
  distanceKm: number;
  elevationGainM?: number;
  createdAt: string;
};

export type ItineraryIntent = {
  mode: "single_day" | "multi_day";
  activity: Activity;
  request: string;
  region?: string;
  start?: string;
  end?: string;
  viaPoints?: string[];
  days?: number;
  nights?: number;
  distanceKm?: number;
  loop: boolean;
  lodging?: "refuge" | "camping" | "either";
  mustVisit?: string;
  difficulty?: "easy" | "moderate" | "hard";
};

export type OutdoorPlace = Coordinate & {
  id: string;
  name: string;
  type: "refuge" | "camping";
  tags: Record<string, string>;
};

export type RoutedLeg = {
  points: TrackPoint[];
  distanceKm: number;
  ascentM?: number;
  descentM?: number;
  usedRadiusMeters?: number;
};
