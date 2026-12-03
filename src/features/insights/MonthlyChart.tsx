/**
 * An amount per month as columns (spending, or income). One series, so one color (Cobalt) and no
 * legend; `label` names it for screen readers. Tap or drag
 * across the chart to pick a month; the readout above it (in the parent) follows. Works as a
 * slider from the keyboard (arrow keys), and a hidden table gives screen readers every value.
 */
import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { monthName } from '../../lib/headline';
import { formatCents } from '../../lib/money';

const W = 320;
const H = 150;
const BASE = 128; // y of the baseline
const TOP = 8;

export function MonthlyChart({
  points,
  selected,
  onSelect,
  label = 'Spending by month',
  valueLabel = 'Spent',
}: {
  points: { month: string; cents: number }[];
  selected: number;
  onSelect: (index: number) => void;
  label?: string;
  valueLabel?: string;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const max = Math.max(1, ...points.map((p) => p.cents));
  const slot = W / Math.max(1, points.length);
  const barWidth = Math.min(18, slot - 6);

  function indexAt(clientX: number): number {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return selected;
    const x = ((clientX - rect.left) / rect.width) * W;
    return Math.max(0, Math.min(points.length - 1, Math.floor(x / slot)));
  }

  function onPointer(e: PointerEvent<SVGSVGElement>) {
    if (e.type === 'pointerdown') e.currentTarget.setPointerCapture(e.pointerId);
    else if (e.buttons === 0 && e.pointerType === 'mouse') return; // hovering, not dragging
    onSelect(indexAt(e.clientX));
  }

  function onKey(e: KeyboardEvent<SVGSVGElement>) {
    const next =
      e.key === 'ArrowLeft' || e.key === 'ArrowDown'
        ? selected - 1
        : e.key === 'ArrowRight' || e.key === 'ArrowUp'
          ? selected + 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? points.length - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    onSelect(Math.max(0, Math.min(points.length - 1, next)));
  }

  const current = points[selected];
  return (
    <div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${String(W)} ${String(H)}`}
        className="w-full touch-pan-y select-none"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={points.length - 1}
        aria-valuenow={selected}
        aria-valuetext={
          current
            ? `${monthName(current.month)} ${current.month.slice(0, 4)}: ${formatCents(current.cents)}`
            : ''
        }
        onPointerDown={onPointer}
        onPointerMove={onPointer}
        onKeyDown={onKey}
      >
        <line x1={0} x2={W} y1={BASE} y2={BASE} className="stroke-hairline" strokeWidth={1} />
        {points.map((p, i) => {
          const h = p.cents > 0 ? Math.max(2, ((BASE - TOP) * p.cents) / max) : 0;
          const x = i * slot + (slot - barWidth) / 2;
          const y = BASE - h;
          const r = Math.min(4, h, barWidth / 2);
          // Rounded top corners only; the bottom stays square on the baseline.
          const d =
            h === 0
              ? ''
              : `M${String(x)},${String(BASE)} V${String(y + r)} Q${String(x)},${String(y)} ${String(x + r)},${String(y)} H${String(x + barWidth - r)} Q${String(x + barWidth)},${String(y)} ${String(x + barWidth)},${String(y + r)} V${String(BASE)} Z`;
          const isSelected = i === selected;
          return (
            <g key={p.month}>
              {d && <path d={d} className="fill-cobalt" fillOpacity={isSelected ? 1 : 0.38} />}
              <text
                x={i * slot + slot / 2}
                y={H - 4}
                textAnchor="middle"
                className={isSelected ? 'fill-ink font-semibold' : 'fill-ink-2'}
                fontSize={11}
              >
                {monthName(p.month).slice(0, 1)}
              </text>
            </g>
          );
        })}
      </svg>
      <table className="sr-only">
        <caption>{label}</caption>
        <thead>
          <tr>
            <th scope="col">Month</th>
            <th scope="col">{valueLabel}</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.month}>
              <th scope="row">
                {monthName(p.month)} {p.month.slice(0, 4)}
              </th>
              <td>{formatCents(p.cents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
