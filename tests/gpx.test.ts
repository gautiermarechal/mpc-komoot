import { describe, expect, it } from "vitest";
import { escapeXml, renderGpx } from "../src/core/gpx";

const waypoints = [
  { lat: 45.9237, lon: 6.8694, name: "Start & finish" },
  { lat: 45.93, lon: 6.88, name: "Viewpoint" }
];

const track = {
  name: "Day 1",
  points: [
    { lat: 45.9237, lon: 6.8694, ele: 1035.2 },
    { lat: 45.93, lon: 6.88 }
  ]
};

describe("renderGpx", () => {
  const gpx = renderGpx({
    name: "Chamonix <loop>",
    activity: "hiking",
    description: "Test route",
    waypoints,
    tracks: [track]
  });

  it("produces a GPX 1.1 document with escaped metadata name", () => {
    expect(gpx).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(gpx).toContain('<gpx version="1.1"');
    expect(gpx).toContain("<name>Chamonix &lt;loop&gt;</name>");
  });

  it("renders waypoints with escaped names", () => {
    expect(gpx).toContain('<wpt lat="45.9237000" lon="6.8694000">');
    expect(gpx).toContain("<name>Start &amp; finish</name>");
  });

  it("renders track points with optional elevation", () => {
    expect(gpx).toContain('<trkpt lat="45.9237000" lon="6.8694000">');
    expect(gpx).toContain("<ele>1035.2</ele>");
    expect(gpx).toContain("<type>hiking</type>");
  });

  it("renders one <trk> per track for multi-day plans", () => {
    const multi = renderGpx({
      name: "Two days",
      activity: "hiking",
      waypoints: [],
      tracks: [track, { name: "Day 2", points: track.points }]
    });
    expect(multi.match(/<trk>/g)).toHaveLength(2);
    expect(multi).toContain("<name>Day 2</name>");
  });

  it("uses the running type for runs", () => {
    const run = renderGpx({ name: "Run", activity: "running", waypoints: [], tracks: [track] });
    expect(run).toContain("<type>running</type>");
  });
});

describe("escapeXml", () => {
  it("escapes the five XML entities", () => {
    expect(escapeXml(`<a href="x">&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;"
    );
  });
});
