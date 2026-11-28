# Duka Admin

**The back-office for a small shop that sells through WhatsApp, a storefront and walk-ins: orders, stock, M-Pesa payments and daily sales in one place.**

[![CI](https://github.com/Victor-Wambua/duka-admin/actions/workflows/ci.yml/badge.svg)](https://github.com/Victor-Wambua/duka-admin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Node](https://img.shields.io/badge/Node-22%20%7C%2024-339933)

**Live demo: <https://victor-wambua.github.io/duka-admin/>** (the shop runs in your browser on invented data; M-Pesa requests go to a live gateway running a mock Daraja). Companion demo, the customer-facing shop: <https://victor-wambua.github.io/duka-storefront/>.

> **Status: portfolio build.** It runs on synthetic sample data. Payments come in three ways: pasted text or CSV in a [documented, synthetic format](docs/MPESA-FORMAT.md), typed in by hand, or through the [payments gateway](#live-gateway). The gateway is wired to a **mock Daraja**: no real money moves and no Safaricom prompt is sent.

![Today dashboard](docs/screenshots/dashboard.png)

## Live demo

The [live demo](https://victor-wambua.github.io/duka-admin/) is static: GitHub Pages serves files, so the server is replaced by code running in your browser.

- **Approach: the real code, in the browser.** The React app, the Hono app (`server/app.ts`, routes, domain, schema, seed) are the repository's own files. Only the database driver and the transport differ: `node:sqlite` becomes SQLite compiled to WebAssembly (sql.js) behind the same `Db` interface (`server/db/sqljs.ts`), and `fetch('/api/...')` is answered by passing the request to the Hono app in the page.
- **Real:** state machine, append-only stock ledger and triggers, M-Pesa parser and matching, end-of-day maths, role checks, CSRF token, login throttling, scrypt (N=16384) and SHA-256 session hashing.
- **Simulated:** no HTTP or TLS, a small cookie jar in the page, the database file kept in your browser's IndexedDB. You control the page, so sign-in and roles protect nothing in the demo.
- **Parity:** `npm run test:api:sqljs` runs the whole API suite against the sql.js adapter. `npm run test:demo` covers the crypto stand-ins, the cookie jar and the in-page API; `npm run test:e2e:demo` drives the built demo in a browser, including offline reload.
- **The one thing that leaves the page** is the gateway traffic described under [Live gateway](#live-gateway). Everything else is invented, kept in your browser, and works offline after one visit (the gateway features then say they cannot connect). `npm run dev:demo` runs it locally; the code is in [`demo/`](demo/).

![How this demo works](docs/screenshots/demo-guide.png)

## Live gateway

The demo is connected to the live [mpesa-gateway](https://github.com/Victor-Wambua/mpesa-gateway) in three places. The gateway is in **mock Daraja** mode: its API, idempotency keys, payment states, double-entry ledger and reconciliation are real and deployed; Safaricom's side (the prompt, the customer, the money) is simulated, so nothing reaches a phone and no real money moves. A live Safaricom sandbox will sit behind the same API later; this app is built against the API, not the mock.

- **Request M-Pesa payment** (order screen, when there is a balance). The phone is prefilled from the order and the amount defaults to the balance. It creates a gateway payment whose `reference` is the order number and sends an `Idempotency-Key`, so a retry cannot ask twice. The order shows the live status: pending, succeeded with the receipt, failed with the reason, cancelled, timed out, or needs review. When it succeeds, the payment is recorded through `confirmPayment`, the same function behind the Payments inbox, so balance, order status, audit trail and takings change as for any other confirmed payment. Recording is idempotent by the gateway payment id (a unique column), so a reload, a double click or two pollers cannot record it twice. In the demo only, a "mock scenario" choice (customer pays, wrong PIN, cancels, pays too late and so on) shows every outcome.
- **Gateway feed** (Payments, Gateway tab). The page polls `GET /v1/feed` with a cursor, backs off while quiet or offline and pauses while the tab is hidden. A gateway payment matches an order only by **exact reference** (`D-0123` names order 123): it is shown as "Exact reference match, high confidence" and recorded with one click. A reference that names no order in this shop (for example a payment from the separate storefront demo) is shown as unmatched, "No order with this reference in this shop", with Dismiss. `needs_review` and late-success payments go in a "Needs a person" list with plain-language next steps and are never recorded automatically. The same M-Pesa receipt pasted from an SMS joins the existing row instead of creating a second.
- **Day close** (Reports). Adds the gateway's own reconciliation for that Nairobi day (`GET /v1/reconciliation`): counts and totals by status, whether its ledger balances, and its exceptions. Closing with unresolved gateway exceptions needs an explicit acknowledgement, like unmatched payments do.

![Request a payment from an order](docs/screenshots/gateway-order-request.png)

![Gateway feed with an exception, a match and an unmatched payment](docs/screenshots/gateway-feed.png)

![Day close with the gateway reconciliation](docs/screenshots/gateway-day-close.png)

**How it is wired.** Browsers call this app's own `/api/gateway/*` routes; the app's server code talks to the gateway through one small module, `server/gateway/client.ts` (an interface, an HTTP client, and `stub.ts` for tests). In the static demo "the server" runs in your browser, so that module calls the gateway from the page. A deployment with a real server (`GATEWAY_URL`, `GATEWAY_KEY`) keeps the key on the server. The server asks the gateway for a payment itself before recording it, so the amount, receipt and reference never come from the browser.

**What to know about the demo setup**

- The key in the static page is the gateway's **publishable** demo key. It is public by design: it can create payments up to KES 1,000 and read them back with phone numbers masked, for a sandbox merchant. A static browser app cannot keep a secret; a production back office would hold a secret key on its server. It lives in `demo/src/gatewayConfig.ts` (override with `VITE_GATEWAY_URL` and `VITE_GATEWAY_KEY`, or `VITE_GATEWAY_URL=off`).
- What leaves the page: each request's amount, the order number as reference, and the phone number you type (use a made-up one), plus reads of the feed and reconciliation. The page's Content-Security-Policy allows that one origin and no other.
- The demo merchant is **shared by every visitor** of the demos, so the feed and the day totals include other people's test payments. Only a payment whose reference is an order number in this shop can be applied.
- The gateway limits requests (20 a minute per address, 5 per phone per 10 minutes); the app shows its message and Retry-After.
- Tests never call the live gateway: the server tests use the stub and the Playwright demo tests stub the network with `page.route`.

## The problem

A small shop takes orders on WhatsApp, in a web shop and at the counter. The owner juggles chat messages, M-Pesa SMS and a notebook. Stock on paper drifts from the shelf. A customer says "I've paid" and someone scrolls through SMS to find it. At closing time nobody can say what today's takings were, or whether the till is short.

Duka Admin ties the three together: an order, the money that paid for it, and the stock it used. Every change is recorded with who made it.

## What it does

- **Today dashboard.** Takings by M-Pesa and cash, orders by status, low-stock alerts, best sellers, a 14-day sales chart and an hour-of-day heat strip. Charts are hand-written SVG, no chart library.
- **Orders.** A kanban board and a table. Create walk-in or WhatsApp orders, see a timeline of who changed what, and move cards by drag or keyboard (`Shift` + arrow keys). Moves are optimistic and roll back if the server says no.
- **Inventory.** Products and variants with on-hand quantity derived from an **append-only stock ledger**. Receive stock, adjust with a mandatory reason, do a stock-take, and read the ledger per product.
- **Payments inbox.** Paste M-Pesa SMS text or import a CSV, or take payments from the [live gateway](#live-gateway). Each payment is matched to open orders by reference, phone and amount, with a confidence badge and the reasons. One click confirms; **nothing is applied automatically**. Partial, overpaid, ambiguous, unmatched and double payments each get their own handling.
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

| Suite                                                                  | Count                                                   | Covers                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API (`node:sqlite`, then again on sql.js)                              | **200 passing** each (161 before the gateway, 39 added) | Order state machine and invalid moves, ledger invariants (random 400-step run), payment matching, parser, a 98-case role matrix, auth and CSRF, end-of-day maths; gateway: the feed matcher, recording idempotent by gateway id (sequential and overlapping calls), exceptions never recorded, reconciliation, the HTTP client against a fake `fetch`, the schema upgrade |
| Demo helpers (`node:test`)                                             | **13 passing**                                          | Crypto stand-ins, cookie jar, in-page API                                                                                                                                                                                                                                                                                                                                 |
| Web (Vitest + Testing Library)                                         | **41 passing**                                          | Kanban keyboard moves, payment card rules, charts, formatting; feed poller backoff, pause when hidden, cursor handling; request status wording                                                                                                                                                                                                                            |
| End-to-end (Playwright)                                                | **2 passing**                                           | Login → create order → confirm payment from the inbox → mark packed → dashboard takings; packer cannot reach money screens                                                                                                                                                                                                                                                |
| End-to-end, built demo (Playwright, gateway stubbed with `page.route`) | **11 passing**                                          | Offline reload, reset; request a payment that succeeds, fails, or needs review; feed match by exact reference, unmatched reference with Dismiss; reconciliation on the day close with the unresolved-exception warning; gateway down                                                                                                                                      |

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
  gateway/        the one module that talks to the payments gateway (client) and its test stub
demo/             Static in-browser demo: sql.js adapter wiring, in-page API, notice bar, gateway config, tests
web/              React app, hand-written CSS with design tokens, SVG charts, unit tests
e2e/              Playwright flow
docs/             CASE-STUDY.md, MPESA-FORMAT.md, screenshots
```

## Configuration

Set in the environment or in a `.env` file (see `.env.example`).

| Variable                      | Default              | Meaning                                                                                                                                          |
| ----------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PORT` / `HOST`               | `4220` / `127.0.0.1` | Where the server listens                                                                                                                         |
| `DB_PATH`                     | `./data/duka.db`     | SQLite file (`:memory:` for a throwaway database)                                                                                                |
| `COOKIE_SECURE`               | `false`              | Set `true` behind HTTPS so the session cookie is `Secure`                                                                                        |
| `DEMO_MODE`                   | `true`               | Shows demo-account buttons. **Set to `false` for anything real.**                                                                                |
| `SEED_PASSWORD`               | `duka-demo`          | Password for the seeded demo staff                                                                                                               |
| `DEFAULT_FLOAT_KES`           | `5000`               | Suggested opening cash float on the close form                                                                                                   |
| `TZ_OFFSET_MINUTES`           | `180`                | Fixed offset that defines "today" (Nairobi, no daylight saving)                                                                                  |
| `GATEWAY_URL` / `GATEWAY_KEY` | unset                | The payments gateway and its API key. Both unset turns the gateway features off. Keep the key in the server's environment, never in the web app. |

## Status and roadmap

Working today: everything listed under "What it does", on synthetic data, with CI on Node 22 and 24.

Known limitations, stated plainly:

- **The gateway is a mock.** Its Daraja side is simulated, so nothing here has been verified against Safaricom's sandbox or production. The SMS and CSV formats are synthetic and unverified against real messages.
- In the static demo the gateway key is publishable and the demo merchant is shared, so the feed includes other visitors' test payments. The app has no per-shop references to separate them.
- Orders must be **paid before packing**; cash on delivery is not modelled yet.
- Single shop, single currency, SQLite, one process. Not load-tested. Staff accounts are seeded; there is no screen to manage them or change a password.
- Stock is reserved at order creation, so an unpaid order holds stock until it is cancelled.

Next steps: the gateway's signed webhooks instead of polling (for a real server), a live sandbox behind the same API, cash-on-delivery terms, daily stock snapshots, staff management, and an offline-tolerant packing screen.

## Author

Built by Victor Wambua — [portfolio](https://victor-wambua.github.io/victor-portfolio/) · [case studies](https://github.com/Victor-Wambua/case-studies)

Released under the [MIT License](LICENSE).
