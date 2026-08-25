"use client";

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Waypoint } from "../src/core/types";

type WaypointListProps = {
  waypoints: Waypoint[];
  hoveredIndex: number | null;
  disabled: boolean;
  onReorder: (waypoints: Waypoint[]) => void;
  onRemove: (index: number) => void;
  onHover: (index: number | null) => void;
};

export default function WaypointList({
  waypoints,
  hoveredIndex,
  disabled,
  onReorder,
  onRemove,
  onHover
}: WaypointListProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  const ids = waypoints.map(
    (waypoint, index) => `${index}:${waypoint.lat.toFixed(6)}:${waypoint.lon.toFixed(6)}`
  );

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    onReorder(arrayMove(waypoints, from, to));
  }

  if (waypoints.length === 0) return null;

  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
        Waypoints
      </h3>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={disabled}>
          <ol className="flex list-none flex-col gap-1.5 p-0">
            {waypoints.map((waypoint, index) => (
              <SortableRow
                key={ids[index]}
                id={ids[index]}
                waypoint={waypoint}
                index={index}
                total={waypoints.length}
                highlighted={hoveredIndex === index}
                disabled={disabled}
                onRemove={onRemove}
                onHover={onHover}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      <p className="mt-2 text-xs text-[var(--muted)]">
        Drag to reorder. Drag markers on the map to move points; click the map to add one.
      </p>
    </section>
  );
}

function SortableRow({
  id,
  waypoint,
  index,
  total,
  highlighted,
  disabled,
  onRemove,
  onHover
}: {
  id: string;
  waypoint: Waypoint;
  index: number;
  total: number;
  highlighted: boolean;
  disabled: boolean;
  onRemove: (index: number) => void;
  onHover: (index: number | null) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled
  });

  const badge = index === 0 ? "A" : index === total - 1 ? "B" : String(index);
  const badgeClasses =
    index === 0
      ? "bg-[var(--accent)] text-[#08110d]"
      : index === total - 1
        ? "bg-[var(--text)] text-[#08110d]"
        : "bg-[var(--panel-soft)] text-[var(--text)]";

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex cursor-grab items-center gap-3 rounded-xl border px-3 py-2 ${
        isDragging ? "z-10 opacity-80" : ""
      } ${
        highlighted
          ? "border-[var(--accent)] bg-[var(--panel-soft)]"
          : "border-[var(--line)] bg-[var(--panel)]"
      }`}
      onMouseEnter={() => onHover(index)}
      onMouseLeave={() => onHover(null)}
      {...attributes}
      {...listeners}
    >
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${badgeClasses}`}
      >
        {badge}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{waypoint.name}</p>
        <p className="text-xs text-[var(--muted)]">
          {waypoint.lat.toFixed(5)}, {waypoint.lon.toFixed(5)}
        </p>
      </div>
      <button
        type="button"
        aria-label={`Remove ${waypoint.name}`}
        className="rounded-lg px-2 py-1 text-[var(--muted)] hover:text-[var(--danger)] disabled:opacity-30"
        disabled={disabled || total <= 2}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => onRemove(index)}
      >
        ×
      </button>
    </li>
  );
}
