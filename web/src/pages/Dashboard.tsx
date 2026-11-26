import type { DashboardDto } from '@shared/dto.js';
import { STATUS_LABEL } from '@shared/constants.js';
import { formatDay, formatKes, formatNumber } from '../lib/format';
import { useResource } from '../lib/useResource';
import { Empty, ErrorBox, Skeleton } from '../ui/States';
import { Icon } from '../ui/Icon';
import { HeatStrip, SalesChart } from '../ui/charts';
import { useAuth } from '../auth';

export function Dashboard() {
  const { data, error, loading, reload } = useResource<DashboardDto>('/dashboard', 30_000);
  const { can } = useAuth();

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Today</h1>
          <p>{data ? formatDay(data.today) : 'Loading'} · the shop at a glance</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn" onClick={() => void reload()} disabled={loading}>
            <Icon name="refresh" size={16} /> Refresh
          </button>
        </div>
      </header>
      {error && !data ? <ErrorBox error={error} onRetry={() => void reload()} /> : null}
      {!data && !error ? <Skeleton rows={6} height={90} /> : null}
      {data ? <DashboardBody d={data} canReports={can('reports:read')} /> : null}
    </>
  );
}

function DashboardBody({ d, canReports }: { d: DashboardDto; canReports: boolean }) {
  const mix = d.takings.totalKes > 0 ? (d.takings.cashKes / d.takings.totalKes) * 100 : 0;
  const open = ['new', 'paid', 'packed', 'out_for_delivery', 'ready_for_pickup'] as const;
  const dispatch = d.statusCounts.out_for_delivery + d.statusCounts.ready_for_pickup;
  const totalSales14 = d.salesByDay.reduce((s, x) => s + x.salesKes, 0);

  return (
    <div className="dash-grid">
      <section className="card card-pad stat span-5" aria-labelledby="t-takings">
        <div className="label" id="t-takings">
          Takings today
        </div>
        <div className="value" data-testid="takings-total" data-value={d.takings.totalKes}>
          <small>KES</small>
          {formatNumber(d.takings.totalKes)}
        </div>
        <div
          className="splitbar"
          role="img"
          aria-label={`${formatKes(d.takings.mpesaKes)} M-Pesa, ${formatKes(d.takings.cashKes)} cash`}
        >
          <span style={{ width: `${100 - mix}%` }} />
          <span style={{ width: `${mix}%` }} />
        </div>
        <div className="legend">
          <span>
            <i style={{ background: 'var(--navy)' }} />
            M-Pesa{' '}
            <strong data-testid="takings-mpesa" data-value={d.takings.mpesaKes}>
              {formatKes(d.takings.mpesaKes)}
            </strong>
          </span>
          <span>
            <i style={{ background: 'var(--amber)' }} />
            Cash{' '}
            <strong data-testid="takings-cash" data-value={d.takings.cashKes}>
              {formatKes(d.takings.cashKes)}
            </strong>
          </span>
        </div>
        <div className="foot">{d.takings.paymentCount} confirmed payments</div>
      </section>

      <section className="card card-pad stat span-3" aria-labelledby="t-orders">
        <div className="label" id="t-orders">
          Orders today
        </div>
        <div className="value">{formatNumber(d.ordersToday.count)}</div>
        <div className="foot">{formatKes(d.ordersToday.salesKes)} in sales</div>
      </section>

      <section className="card card-pad stat span-4" aria-labelledby="t-wait">
        <div className="label" id="t-wait">
          Waiting for confirmation
        </div>
        <div className="value">
          <small>KES</small>
          {formatNumber(d.awaiting.kes)}
        </div>
        <div className="foot">
          {d.awaiting.count === 0 ? (
            'Inbox is clear'
          ) : (
            <>
              {d.awaiting.count} M-Pesa payments · <a href="#/payments">open the inbox</a>
            </>
          )}
        </div>
      </section>

      <section className="card span-12" aria-labelledby="t-status">
        <div className="card-head">
          <h2 id="t-status">Orders by status</h2>
          <a href="#/orders" className="sub">
            Open the board
          </a>
        </div>
        <ul className="status-strip">
          {open
            .filter((s) => s !== 'out_for_delivery' && s !== 'ready_for_pickup')
            .map((s) => (
              <li key={s}>
                <a href="#/orders" className={`status-tile ${s}`}>
                  <span className="n">{d.statusCounts[s]}</span>
                  <span>{STATUS_LABEL[s]}</span>
                </a>
              </li>
            ))}
          <li>
            <a href="#/orders" className="status-tile out_for_delivery">
              <span className="n">{dispatch}</span>
              <span>Out / ready</span>
            </a>
          </li>
          <li>
            <a href="#/orders" className="status-tile completed">
              <span className="n">{d.statusCounts.completed}</span>
              <span>Completed today</span>
            </a>
          </li>
          <li>
            <a href="#/orders" className="status-tile cancelled">
              <span className="n">{d.statusCounts.cancelled}</span>
              <span>Cancelled today</span>
            </a>
          </li>
        </ul>
      </section>

      <section className="card span-8" aria-labelledby="t-14">
        <div className="card-head">
          <h2 id="t-14">Sales, last 14 days</h2>
          <span className="sub">{formatKes(totalSales14)} total</span>
        </div>
        <div className="card-pad">
          <SalesChart data={d.salesByDay} today={d.today} />
        </div>
      </section>

      <section className="card span-4" aria-labelledby="t-best">
        <div className="card-head">
          <h2 id="t-best">Best sellers</h2>
          <span className="sub">14 days, by units</span>
        </div>
        {d.bestSellers.length === 0 ? (
          <Empty icon="orders" title="No sales yet" />
        ) : (
          <ol className="bars">
            {d.bestSellers.map((b, i) => (
              <li key={b.name}>
                <div className="bars-row">
                  <span>
                    <span className="rank">{i + 1}</span> {b.name}
                  </span>
                  <strong>{b.qty}</strong>
                </div>
                <div className="bar-track">
                  <span style={{ width: `${(b.qty / (d.bestSellers[0]?.qty || 1)) * 100}%` }} />
                </div>
                <div className="muted bars-sub">{formatKes(b.revenueKes)}</div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="card span-7" aria-labelledby="t-hours">
        <div className="card-head">
          <h2 id="t-hours">When customers order</h2>
          <span className="sub">orders by hour, last 14 days</span>
        </div>
        <div className="card-pad" style={{ display: 'grid', gap: 'var(--s-4)' }}>
          <HeatStrip data={d.hourly} label="Orders by hour over the last 14 days" />
          <div>
            <div className="muted" style={{ fontSize: 'var(--fs-sm)', marginBottom: 6 }}>
              Today so far
            </div>
            <HeatStrip data={d.hourlyToday} label="Orders by hour today" />
          </div>
        </div>
      </section>

      <section className="card span-5" aria-labelledby="t-low">
        <div className="card-head">
          <h2 id="t-low">Low stock</h2>
          <a href="#/inventory" className="sub">
            Inventory
          </a>
        </div>
        {d.lowStock.length === 0 ? (
          <Empty icon="inventory" title="Nothing is running low" />
        ) : (
          <ul className="low-list">
            {d.lowStock.map((l) => (
              <li key={l.variantId}>
                <span>
                  {l.name}
                  <span className="muted mono"> {l.sku}</span>
                </span>
                <span className={`badge ${l.onHand === 0 ? 'cancelled' : 'packed'}`}>
                  {l.onHand} left · reorder at {l.reorderLevel}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {canReports ? (
        <p className="muted span-12" style={{ fontSize: 'var(--fs-sm)' }}>
          End of day? <a href="#/reports">Close the day</a> to compare counted cash and M-Pesa with
          what the system expects.
        </p>
      ) : null}
    </div>
  );
}
