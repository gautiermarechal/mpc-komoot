"use client";

import { useMemo, type MouseEvent } from "react";
import { haversineKm } from "../src/core/geo";
import type { Activity, TrackPoint } from "../src/core/types";

type Sample = { lat: number; lon: number; distanceKm: number; ele: number };

export default function ElevationChart({
  points,
  activity,
  hoverPoint,
  onHoverPoint
}: {
  points: TrackPoint[];
  activity: Activity;
  hoverPoint: TrackPoint | null;
  onHoverPoint: (point: TrackPoint | null) => void;
}) {
  const samples = useMemo(() => buildSamples(points), [points]);
  if (samples.length < 2) return null;

  const width = 640;
  const height = 140;
  const padding = 16;
  const maxDistance = samples[samples.length - 1].distanceKm || 1;
  let minEle = samples[0].ele;
  let maxEle = samples[0].ele;
  for (const sample of samples) {
    if (sample.ele < minEle) minEle = sample.ele;
    if (sample.ele > maxEle) maxEle = sample.ele;
  }
  const range = Math.max(1, maxEle - minEle);
  const color = activity === "running" ? "var(--accent-run)" : "var(--accent)";

  const x = (distanceKm: number) =>
    padding + (distanceKm / maxDistance) * (width - padding * 2);
  const y = (ele: number) =>
    height - padding - ((ele - minEle) / range) * (height - padding * 2);
  const path = samples
    .map(
      (sample, index) =>
        `${index === 0 ? "M" : "L"} ${x(sample.distanceKm).toFixed(2)} ${y(sample.ele).toFixed(2)}`
    )
    .join(" ");

  const active = hoverPoint ? samples[nearestSampleIndex(samples, hoverPoint)] : undefined;

  function handleMove(event: MouseEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const svgX = ((event.clientX - rect.left) / rect.width) * width;
    const ratio = Math.min(1, Math.max(0, (svgX - padding) / (width - padding * 2)));
    const target = ratio * maxDistance;
    let best = 0;
    for (let index = 1; index < samples.length; index += 1) {
      if (
        Math.abs(samples[index].distanceKm - target) <
        Math.abs(samples[best].distanceKm - target)
      ) {
        best = index;
      }
    }
    onHoverPoint(samples[best]);
  }

  return (
    <div className="glass px-4 py-3">
      <div className="mb-1 flex items-baseline justify-between text-xs text-[var(--muted)]">
        <span className="font-semibold uppercase tracking-wider">Elevation</span>
        <span>
          {active
            ? `${active.distanceKm.toFixed(1)} km · ${Math.round(active.ele)} m`
            : `${Math.round(minEle)}–${Math.round(maxEle)} m`}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="block w-full"
        role="img"
        aria-label="Elevation profile"
        onMouseMove={handleMove}
        onMouseLeave={() => onHoverPoint(null)}
      >
        <defs>
          <linearGradient id="elevation-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.35" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <path
          d={`${path} L ${(width - padding).toFixed(2)} ${(height - padding).toFixed(2)} L ${padding} ${(height - padding).toFixed(2)} Z`}
          fill="url(#elevation-fill)"
        />
        <path d={path} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" />
        {active ? (
          <>
            <line
              x1={x(active.distanceKm)}
              x2={x(active.distanceKm)}
              y1={padding}
              y2={height - padding}
              stroke="rgba(255,255,255,0.35)"
              strokeDasharray="3 3"
            />
            <circle
              cx={x(active.distanceKm)}
              cy={y(active.ele)}
              r="4.5"
              fill={color}
              stroke="#0b100e"
              strokeWidth="2"
            />
          </>
        ) : null}
      </svg>
    </div>
  );
}

function buildSamples(points: TrackPoint[]): Sample[] {
  const samples: Sample[] = [];
  let distanceKm = 0;
  for (let index = 0; index < points.length; index += 1) {
    if (index > 0) distanceKm += haversineKm(points[index - 1], points[index]);
    const ele = points[index].ele;
    if (typeof ele === "number") {
      samples.push({ lat: points[index].lat, lon: points[index].lon, distanceKm, ele });
    }
  }
  return samples;
}

function nearestSampleIndex(samples: Sample[], point: TrackPoint): number {
  let best = 0;
  for (let index = 1; index < samples.length; index += 1) {
    const bestDelta =
      Math.abs(samples[best].lat - point.lat) + Math.abs(samples[best].lon - point.lon);
    const delta =
      Math.abs(samples[index].lat - point.lat) + Math.abs(samples[index].lon - point.lon);
    if (delta < bestDelta) best = index;
  }
  return best;
}
