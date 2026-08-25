import type { Activity, TrackPoint, Waypoint } from "./types";

export type GpxTrack = { name: string; points: TrackPoint[] };

export function renderGpx(options: {
  name: string;
  activity: Activity;
  description?: string;
  waypoints: Waypoint[];
  tracks: GpxTrack[];
}): string {
  const waypointXml = options.waypoints
    .map(
      (waypoint) =>
        `  <wpt lat="${waypoint.lat.toFixed(7)}" lon="${waypoint.lon.toFixed(7)}">\n` +
        `    <name>${escapeXml(waypoint.name)}</name>\n` +
        `  </wpt>`
    )
    .join("\n");

  const trackXml = options.tracks
    .map((track) => {
      const trackPoints = track.points
        .map((point) => {
          const elevation =
            point.ele !== undefined
              ? `\n        <ele>${point.ele.toFixed(1)}</ele>`
              : "";
          return (
            `      <trkpt lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}">` +
            `${elevation}\n      </trkpt>`
          );
        })
        .join("\n");

      return `  <trk>
    <name>${escapeXml(track.name)}</name>
    <type>${options.activity}</type>
    <trkseg>
${trackPoints}
    </trkseg>
  </trk>`;
    })
    .join("\n");

  const description = options.description
    ? `\n    <desc>${escapeXml(options.description)}</desc>`
    : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="trace-itinerary-studio" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escapeXml(options.name)}</name>${description}
    <time>${new Date().toISOString()}</time>
  </metadata>
${waypointXml}
${trackXml}
</gpx>
`;
}

export function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
