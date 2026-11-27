import { useState } from 'react';
import { formatKes, formatNumber } from '../lib/format';
import { formatDay } from '../lib/format';

/** A round axis maximum and step so gridlines land on tidy numbers (1, 2, 5 x 10^k). */
export function niceScale(max: number, ticks = 4): { top: number; step: number } {
  if (max <= 0) return { top: ticks, step: 1 };
  const raw = max / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const unit = [1, 2, 5, 10].find((m) => m * pow >= raw) as number;
  const step = unit * pow;
  return { top: step * Math.ceil(max / step), step };
}

const compact = (n: number) => (n >= 1000 ? `${n / 1000}k` : String(n));

export interface DayPoint {
  day: string;
  salesKes: number;
  orders: number;
}

/** 14-day sales as hand-written SVG bars. No chart library; bars are focusable and described. */
export function SalesChart({ data, today }: { data: DayPoint[]; today: string }) {
  const [active, setActive] = useState<number | null>(null);
  const W = 640;
  const H = 230;
  const pad = { l: 38, r: 8, t: 14, b: 26 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;
  const { top, step } = niceScale(Math.max(0, ...data.map((d) => d.salesKes)));
  const slot = innerW / Math.max(1, data.length);
  const barW = slot * 0.62;
  const y = (v: number) => pad.t + innerH - (v / top) * innerH;
  const total = data.reduce((s, d) => s + d.salesKes, 0);
  const summary = `Sales for the last ${data.length} days, ${formatKes(total)} in total. ${data
    .map((d) => `${formatDay(d.day)} ${formatKes(d.salesKes)}`)
    .join('; ')}.`;

  return (
    <svg
      className="chart"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={summary}
      style={{ width: '100%', height: 'auto', display: 'block' }}
    >
      {Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step).map((v) => (
        <g key={v}>
          <line
            x1={pad.l}
            x2={W - pad.r}
            y1={y(v)}
            y2={y(v)}
            stroke="var(--border)"
            strokeDasharray={v === 0 ? undefined : '3 4'}
          />
          <text x={pad.l - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--text-3)">
            {compact(v)}
          </text>
        </g>
      ))}
      <g role="list">
        {data.map((d, i) => {
          const x = pad.l + i * slot + (slot - barW) / 2;
          const h = Math.max(d.salesKes > 0 ? 2 : 0, innerH - (y(d.salesKes) - pad.t));
          const isToday = d.day === today;
          const on = active === i;
          return (
            <g
              key={d.day}
              tabIndex={0}
              role="listitem"
              aria-label={`${formatDay(d.day)}: ${formatKes(d.salesKes)} from ${d.orders} orders`}
              onMouseEnter={() => setActive(i)}
              onMouseLeave={() => setActive(null)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
              style={{ outline: 'none' }}
            >
              <rect
                x={pad.l + i * slot}
                y={pad.t}
                width={slot}
                height={innerH}
                fill="transparent"
              />
              <rect
                x={x}
                y={pad.t + innerH - h}
                width={barW}
                height={h}
                rx={3}
                fill={isToday ? 'var(--amber)' : 'var(--chart-bar, #2b4a86)'}
                opacity={active !== null && !on ? 0.55 : 1}
              />
              {on ? (
                <g>
                  <rect
                    x={Math.min(Math.max(x + barW / 2 - 62, 2), W - 126)}
                    y={Math.max(pad.t + innerH - h - 46, 0)}
                    width={124}
                    height={38}
                    rx={6}
                    fill="var(--navy)"
                  />
                  <text
                    x={Math.min(Math.max(x + barW / 2, 64), W - 64)}
                    y={Math.max(pad.t + innerH - h - 46, 0) + 16}
                    textAnchor="middle"
                    fontSize="11"
                    fill="#fff"
                    fontWeight="700"
                  >
                    {formatKes(d.salesKes)}
                  </text>
                  <text
                    x={Math.min(Math.max(x + barW / 2, 64), W - 64)}
                    y={Math.max(pad.t + innerH - h - 46, 0) + 30}
                    textAnchor="middle"
                    fontSize="10.5"
                    fill="#c9d1ea"
                  >
                    {formatNumber(d.orders)} orders
                  </text>
                </g>
              ) : null}
              <text
                x={x + barW / 2}
                y={H - 8}
                textAnchor="middle"
                fontSize="10.5"
                fill={isToday ? 'var(--text)' : 'var(--text-3)'}
                fontWeight={isToday ? 700 : 400}
              >
                {d.day.slice(8)}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}

export function heatLevel(value: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0 || max <= 0) return 0;
  const r = value / max;
  return r <= 0.25 ? 1 : r <= 0.5 ? 2 : r <= 0.75 ? 3 : 4;
}

const hourLabel = (h: number) => `${h % 12 || 12}${h >= 12 ? 'pm' : 'am'}`;

/** Orders by hour of day as a row of tinted cells. */
export function HeatStrip({
  data,
  label,
}: {
  data: { hour: number; orders: number }[];
  label: string;
}) {
  const used = data.filter((d) => d.orders > 0).map((d) => d.hour);
  const from = Math.min(6, ...(used.length ? used : [6]));
  const to = Math.max(21, ...(used.length ? used : [21]));
  const cells = data.filter((d) => d.hour >= from && d.hour <= to);
  const max = Math.max(0, ...cells.map((c) => c.orders));
  const peak = cells.find((c) => c.orders === max && max > 0);
  return (
    <figure className="heat" aria-label={label} style={{ margin: 0 }}>
      <div className="heat-row" role="list">
        {cells.map((c) => (
          <div
            key={c.hour}
            role="listitem"
            className={`heat-cell l${heatLevel(c.orders, max)}`}
            title={`${hourLabel(c.hour)}: ${c.orders} orders`}
            aria-label={`${hourLabel(c.hour)}: ${c.orders} orders`}
          >
            <span>{c.orders > 0 ? c.orders : ''}</span>
          </div>
        ))}
      </div>
      <div className="heat-axis" aria-hidden="true">
        {cells.map((c) => (
          <span key={c.hour}>{c.hour % 3 === 0 ? hourLabel(c.hour) : ''}</span>
        ))}
      </div>
      <figcaption className="muted" style={{ marginTop: 6, fontSize: 'var(--fs-sm)' }}>
        {peak ? `Busiest hour: ${hourLabel(peak.hour)} (${peak.orders} orders)` : 'No orders yet'}
      </figcaption>
    </figure>
  );
}
