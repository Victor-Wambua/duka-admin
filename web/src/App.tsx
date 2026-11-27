import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { Permission } from '@shared/permissions.js';
import { useAuth } from './auth';
import { navigate, useRoute } from './lib/router';
import { Dashboard } from './pages/Dashboard';
import { Login } from './pages/Login';
import { OrdersPage } from './pages/Orders';
import { InventoryPage } from './pages/Inventory';
import { PaymentsPage } from './pages/Payments';
import { CustomersPage } from './pages/Customers';
import { ReportsPage } from './pages/Reports';
import { PackingPage } from './pages/Packing';
import { Icon, Logo } from './ui/Icon';
import { Dialog } from './ui/Dialog';
import { Empty } from './ui/States';

interface NavItem {
  to: string;
  key: string;
  label: string;
  icon: string;
  perm: Permission;
}

const NAV: NavItem[] = [
  { to: '/', key: 'd', label: 'Today', icon: 'dashboard', perm: 'dashboard:view' },
  { to: '/orders', key: 'o', label: 'Orders', icon: 'orders', perm: 'orders:read' },
  { to: '/inventory', key: 'i', label: 'Inventory', icon: 'inventory', perm: 'inventory:read' },
  { to: '/payments', key: 'p', label: 'Payments', icon: 'payments', perm: 'payments:read' },
  { to: '/customers', key: 'c', label: 'Customers', icon: 'customers', perm: 'customers:read' },
  { to: '/reports', key: 'r', label: 'Reports', icon: 'reports', perm: 'reports:read' },
];
const PACKING: NavItem = {
  to: '/packing',
  key: 'k',
  label: 'Packing',
  icon: 'packing',
  perm: 'packing:view',
};

const SHORTCUTS: [string, string][] = [
  ['g then d', 'Go to Today'],
  ['g then o', 'Go to Orders'],
  ['g then i', 'Go to Inventory'],
  ['g then p', 'Go to Payments'],
  ['g then c', 'Go to Customers'],
  ['g then r', 'Go to Reports'],
  ['n', 'New order'],
  ['/', 'Focus the search box'],
  ['Shift + ← / →', 'Move a focused order card between columns'],
  ['?', 'Show this list'],
  ['Esc', 'Close a dialog'],
];

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable;
}

function useShortcuts(items: NavItem[], onHelp: () => void, canCreate: boolean) {
  useEffect(() => {
    let pendingG = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (document.querySelector('dialog[open]')) return;
      const k = e.key.toLowerCase();
      if (pendingG && Date.now() - pendingG < 1200) {
        pendingG = 0;
        const item = items.find((i) => i.key === k);
        if (item) {
          e.preventDefault();
          navigate(item.to);
        }
        return;
      }
      if (k === 'g') pendingG = Date.now();
      else if (k === 'n' && canCreate) {
        e.preventDefault();
        navigate('/orders/new');
      } else if (k === '/') {
        const box = document.querySelector<HTMLInputElement>('[data-search]');
        if (box) {
          e.preventDefault();
          box.focus();
        }
      } else if (e.key === '?') onHelp();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, onHelp, canCreate]);
}

/** `banner` is optional chrome rendered right after the skip link (the static demo uses it for its notice). */
export function App({ banner }: { banner?: ReactNode } = {}) {
  const { user, ready, can, logout } = useAuth();
  const route = useRoute();
  const [help, setHelp] = useState(false);
  const items = user?.role === 'packer' ? [PACKING] : NAV.filter((n) => can(n.perm));
  useShortcuts(items, () => setHelp(true), can('orders:create'));

  useEffect(() => {
    if (user?.role === 'packer' && route.parts[0] !== 'packing') navigate('/packing');
  }, [user, route.parts]);

  const section0 = route.parts[0] ?? '';
  const viewLabel = !user
    ? 'Sign in'
    : (items.find((i) => i.to === `/${section0}` || (section0 === '' && i.to === '/'))?.label ??
      'Not found');
  useEffect(() => {
    document.title = `${viewLabel} · Duka Admin`;
  }, [viewLabel]);

  if (!ready)
    return (
      <>
        {banner}
        <div className="login" role="status" aria-label="Loading" />
      </>
    );
  if (!user)
    return (
      <>
        {banner}
        <Login />
      </>
    );

  const section = route.parts[0] ?? '';
  const current =
    items.find((i) => i.to === `/${section}`) ??
    (section === '' ? items.find((i) => i.to === '/') : undefined);

  let page;
  switch (section) {
    case '':
      page = can('dashboard:view') ? <Dashboard /> : <Denied />;
      break;
    case 'orders':
      page = can('orders:read') ? <OrdersPage route={route} /> : <Denied />;
      break;
    case 'inventory':
      page = can('inventory:read') ? <InventoryPage /> : <Denied />;
      break;
    case 'payments':
      page = can('payments:read') ? <PaymentsPage /> : <Denied />;
      break;
    case 'customers':
      page = can('customers:read') ? <CustomersPage /> : <Denied />;
      break;
    case 'reports':
      page = can('reports:read') ? <ReportsPage /> : <Denied />;
      break;
    case 'packing':
      page = can('packing:view') ? <PackingPage /> : <Denied />;
      break;
    default:
      page = (
        <Empty icon="search" title="Page not found">
          That address does not exist. <a href="#/">Back to Today</a>
        </Empty>
      );
  }

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      {banner}
      <div className="shell">
        <aside className="sidebar">
          <div className="brand">
            <Logo />
            <span>
              Duka Admin
              <small>Mtaani Fresh Mart</small>
            </span>
          </div>
          <nav className="nav" aria-label="Main">
            {items.map((n) => (
              <a
                key={n.to}
                href={`#${n.to}`}
                aria-current={current?.to === n.to ? 'page' : undefined}
              >
                <Icon name={n.icon} />
                <span>{n.label}</span>
              </a>
            ))}
          </nav>
          <div className="sidebar-foot">
            <div>
              <div className="who">{user.name}</div>
              <div className="role">{user.role}</div>
            </div>
            {user.role !== 'packer' ? (
              <button type="button" onClick={() => setHelp(true)}>
                <Icon name="keyboard" size={15} /> Shortcuts
              </button>
            ) : null}
            <button type="button" onClick={() => void logout()}>
              <Icon name="logout" size={15} /> Sign out
            </button>
          </div>
        </aside>
        <main className="main" id="main" tabIndex={-1}>
          <div className="mobile-account">
            <span>
              {user.name} <span className="role">{user.role}</span>
            </span>
            <button type="button" className="btn btn-sm" onClick={() => void logout()}>
              Sign out
            </button>
          </div>
          {page}
        </main>
      </div>
      <Dialog open={help} onClose={() => setHelp(false)} title="Keyboard shortcuts">
        <dl className="shortcuts">
          {SHORTCUTS.map(([k, d]) => (
            <div key={k}>
              <dt>
                <kbd>{k}</kbd>
              </dt>
              <dd>{d}</dd>
            </div>
          ))}
        </dl>
      </Dialog>
    </>
  );
}

function Denied() {
  return (
    <Empty icon="lock" title="Your role cannot open this page">
      Ask the shop owner if you need access.
    </Empty>
  );
}
