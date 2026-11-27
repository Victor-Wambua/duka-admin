# Duka Admin

**The back-office for a small shop that sells through WhatsApp, a storefront and walk-ins: orders, stock, M-Pesa payments and daily sales in one place.**

[![CI](https://github.com/Victor-Wambua/duka-admin/actions/workflows/ci.yml/badge.svg)](https://github.com/Victor-Wambua/duka-admin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Node](https://img.shields.io/badge/Node-22%20%7C%2024-339933)

**Live demo: <https://victor-wambua.github.io/duka-admin/>** (runs in your browser on invented data). Companion demo, the customer-facing shop: <https://victor-wambua.github.io/duka-storefront/>.

> **Status: portfolio build.** It runs locally on synthetic sample data. There is no live M-Pesa connection; payments come in as pasted text or CSV in a [documented, synthetic format](docs/MPESA-FORMAT.md).

![Today dashboard](docs/screenshots/dashboard.png)

## Live demo

The [live demo](https://victor-wambua.github.io/duka-admin/) is static: GitHub Pages serves files, so the server is replaced by code running in your browser.

- **Approach: the real code, in the browser.** The React app, the Hono app (`server/app.ts`, routes, domain, schema, seed) are the repository's own files. Only the database driver and the transport differ: `node:sqlite` becomes SQLite compiled to WebAssembly (sql.js) behind the same `Db` interface (`server/db/sqljs.ts`), and `fetch('/api/...')` is answered by passing the request to the Hono app in the page.
- **Real:** state machine, append-only stock ledger and triggers, M-Pesa parser and matching, end-of-day maths, role checks, CSRF token, login throttling, scrypt (N=16384) and SHA-256 session hashing.
- **Simulated:** no HTTP or TLS, a small cookie jar in the page, the database file kept in your browser's IndexedDB. You control the page, so sign-in and roles protect nothing in the demo.
- **Parity:** `npm run test:api:sqljs` runs the whole API suite against the sql.js adapter. `npm run test:demo` covers the crypto stand-ins, the cookie jar and the in-page API; `npm run test:e2e:demo` drives the built demo in a browser, including offline reload.
- Everything is invented, kept in your browser, and works offline after one visit. `npm run dev:demo` runs it locally; the code is in [`demo/`](demo/).

![How this demo works](docs/screenshots/demo-guide.png)

## The problem

A small shop takes orders on WhatsApp, in a web shop and at the counter. The owner juggles chat messages, M-Pesa SMS and a notebook. Stock on paper drifts from the shelf. A customer says "I've paid" and someone scrolls through SMS to find it. At closing time nobody can say what today's takings were, or whether the till is short.

Duka Admin ties the three together: an order, the money that paid for it, and the stock it used. Every change is recorded with who made it.

## What it does

- **Today dashboard.** Takings by M-Pesa and cash, orders by status, low-stock alerts, best sellers, a 14-day sales chart and an hour-of-day heat strip. Charts are hand-written SVG, no chart library.
- **Orders.** A kanban board and a table. Create walk-in or WhatsApp orders, see a timeline of who changed what, and move cards by drag or keyboard (`Shift` + arrow keys). Moves are optimistic and roll back if the server says no.
- **Inventory.** Products and variants with on-hand quantity derived from an **append-only stock ledger**. Receive stock, adjust with a mandatory reason, do a stock-take, and read the ledger per product.
- **Payments inbox.** Paste M-Pesa SMS text or import a CSV. Each payment is matched to open orders by reference, phone and amount, with a confidence badge and the reasons. One click confirms; **nothing is applied automatically**. Partial, overpaid, ambiguous, unmatched and double payments each get their own handling.
- **Customers.** History, lifetime value and outstanding balance.
- **Reports.** End-of-day close (expected versus counted cash and M-Pesa, variance, a required note), close history, and CSV exports of orders, payments, the stock ledger and daily sales.
- **Roles.** Owner, cashier and packer, enforced on the server. A packer sees only a phone-friendly packing queue with no prices or payments.
- **Accessible and responsive.** Keyboard shortcuts (press `?`), visible focus, dark mode, reduced-motion support, and a layout that works from 360px.

|                                                        |                                                               |
| ------------------------------------------------------ | ------------------------------------------------------------- |
| ![Orders board](docs/screenshots/orders-board.png)     | ![Payments inbox](docs/screenshots/payments-inbox.png)        |
| ![Stock ledger](docs/screenshots/inventory-ledger.png) | ![Ambiguous payment](docs/screenshots/payments-ambiguous.png) |
| ![Daily close](docs/screenshots/daily-close.png)       |                                                               |

Packing queue on a phone: [docs/screenshots/packing-mobile.png](docs/screenshots/packing-mobile.png)

## Quick start

Requires **Node 22.13 or newer** (it uses the built-in `node:sqlite`, so nothing native to compile).

```sh
git clone https://github.com/Victor-Wambua/duka-admin.git
cd duka-admin
npm ci
npm run seed      # loads the synthetic demo shop into ./data/duka.db
npm run dev       # API on :4220, web app on http://localhost:4221
```

Open <http://localhost:4221> and pick a demo account on the sign-in screen. All are synthetic; the password is `duka-demo`.

| Username | Role    | Sees                                                                     |
| -------- | ------- | ------------------------------------------------------------------------ |
| `amina`  | owner   | Everything, including cost prices, reports and the daily close           |
| `brian`  | cashier | Orders, payments, customers, read-only stock. No reports, no stock edits |
| `chege`  | packer  | The packing queue only                                                   |

To run the single deployable server instead (API and built web app together):

```sh
npm run build
npm start         # http://127.0.0.1:4220
```

`npm run seed -- --reset` wipes and reloads the demo data. The seed is deterministic and relative to today: about 620 orders over 45 days, ~610 payments, 62 products (88 variants), 72 customers, 44 closed days, and a deliberately messy inbox (a clean match, a partial, an overpayment, an ambiguous one, a double payment, and some unmatched).

## How it works

```mermaid
flowchart LR
  subgraph Web["Web (React 19, Vite)"]
    UI[Screens] --> API_CLIENT[fetch + CSRF header]
  end
  subgraph Server["Server (Hono, Node 22/24)"]
    MW[Session + CSRF + role guard] --> ROUTES[Routes + Zod]
    ROUTES --> DOMAIN[Domain: orders, payments, stock, close]
    DOMAIN --> DB[(SQLite via node:sqlite)]
  end
  API_CLIENT --> MW
  SHARED[[shared/: permissions, state machine, DTOs]] -.-> UI
  SHARED -.-> DOMAIN
```

- **Money is integer KES** everywhere. Order lines snapshot name and price at order time.
- **Stock is a ledger.** On-hand is `SUM(qty_delta)`; triggers refuse updates and deletes. Stock is reserved when an order is created and returned on cancel.
- **The order state machine** lives in `shared/transitions.ts`, used by the server to enforce and by the UI to decide which moves to offer: `new → paid → packed → out for delivery / ready for pickup → completed`, with `cancelled` from the first three stages. `new → paid` happens automatically when payments cover the total.
- **Payment matching** scores reference (60), payer phone (25), exact amount (30), name overlap and timing; two close candidates make the match ambiguous. A person always confirms. Payments, allocations, audit rows and day closes are append-only too.
- **Auth.** scrypt password hashes, random session tokens stored only as hashes, `httpOnly` `SameSite=Lax` cookie, per-session CSRF token plus an origin check, login throttling, and a strict Content-Security-Policy.

Design decisions and trade-offs are in the [case study](docs/CASE-STUDY.md).

## Testing

```sh
npm test            # API integration tests + web unit tests
npm run test:e2e    # Playwright: builds, seeds a fresh database, runs the browser flow
npm run check       # lint + typecheck + tests
```

Last run on my machine (Node 26 locally; CI runs Node 22 and 24):

| Suite                                                                   | Count                | Covers                                                                                                                                                           |
| ----------------------------------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API (`node:test`, in-memory DB, run on node:sqlite and again on sql.js) | **161 passing** each | Order state machine and invalid moves, ledger invariants (random 400-step run), payment matching, parser, a 98-case role matrix, auth and CSRF, end-of-day maths |
| Web (Vitest + Testing Library)                                          | **34 passing**       | Kanban keyboard moves, payment card rules, charts, formatting                                                                                                    |
| End-to-end (Playwright)                                                 | **2 passing**        | Login → create order → confirm payment from the inbox → mark packed → dashboard takings; packer cannot reach money screens                                       |

Tests are offline and deterministic: an injected clock, an in-memory database and no network.

## Accessibility notes

A review of the demo build changed: a distinct page title per view, an `h1` on the sign-in screen, underlined links inside text, darker secondary text and heat-strip colours (all 4.5:1 or better, light and dark), a mobile bottom bar that no longer crowds (account actions moved to the top of the page), 44px controls on touch screens, focusable scrolling tables, and no sideways scroll down to 320px. Checked with axe-core and keyboard use; not tested with a screen reader.

## Project layout

```
server/           Hono app, domain logic, SQLite schema, seed, API tests
  domain/         orders, payments, matching, parser, stock ledger, reports
  routes/         HTTP routes with Zod validation and permission guards
  auth/           scrypt, sessions, CSRF
  seed/           deterministic synthetic demo shop
shared/           permissions, order state machine, DTOs, close arithmetic (used by both sides)
demo/             Static in-browser demo: sql.js adapter wiring, in-page API, notice bar, tests
web/              React app, hand-written CSS with design tokens, SVG charts, unit tests
e2e/              Playwright flow
docs/             CASE-STUDY.md, MPESA-FORMAT.md, screenshots
```

## Configuration

Set in the environment or in a `.env` file (see `.env.example`).

| Variable            | Default              | Meaning                                                           |
| ------------------- | -------------------- | ----------------------------------------------------------------- |
| `PORT` / `HOST`     | `4220` / `127.0.0.1` | Where the server listens                                          |
| `DB_PATH`           | `./data/duka.db`     | SQLite file (`:memory:` for a throwaway database)                 |
| `COOKIE_SECURE`     | `false`              | Set `true` behind HTTPS so the session cookie is `Secure`         |
| `DEMO_MODE`         | `true`               | Shows demo-account buttons. **Set to `false` for anything real.** |
| `SEED_PASSWORD`     | `duka-demo`          | Password for the seeded demo staff                                |
| `DEFAULT_FLOAT_KES` | `5000`               | Suggested opening cash float on the close form                    |
| `TZ_OFFSET_MINUTES` | `180`                | Fixed offset that defines "today" (Nairobi, no daylight saving)   |

## Status and roadmap

Working today: everything listed under "What it does", on synthetic data, with CI on Node 22 and 24.

Known limitations, stated plainly:

- **No M-Pesa integration.** The SMS and CSV formats are synthetic and unverified against real messages.
- Orders must be **paid before packing**; cash on delivery is not modelled yet.
- Single shop, single currency, SQLite, one process. Not load-tested. Staff accounts are seeded; there is no screen to manage them or change a password.
- Stock is reserved at order creation, so an unpaid order holds stock until it is cancelled.

Next steps: a signed M-Pesa callback endpoint feeding the same inbox, cash-on-delivery terms, daily stock snapshots, staff management, and an offline-tolerant packing screen.

## Author

Built by Victor Wambua — [portfolio](https://victor-wambua.github.io/victor-portfolio/) · [case studies](https://github.com/Victor-Wambua/case-studies)

Released under the [MIT License](LICENSE).
