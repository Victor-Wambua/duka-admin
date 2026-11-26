# Duka Admin: case study

## The problem

A small shop in Nairobi sells three ways at once: people walk in, people message on WhatsApp, and a few order through a web storefront. The owner's back-office is a phone, a notebook and a stream of M-Pesa SMS. Stock in the notebook drifts from the shelf. A customer says "I've paid" and someone scrolls the SMS to find it. At closing time nobody can say what today's takings really were, or whether the cash drawer is short.

I work on the systems behind the money for a living, so this is a problem I recognise from the finance side: not a lack of data, but no single place where an order, a payment and a stock movement are tied together and checked against each other.

## Goals and non-goals

**Goals**

- One place for orders, stock, M-Pesa payments and the daily close.
- A record that can be trusted: every stock change and every money decision traceable to a person.
- Usable by three kinds of staff, each seeing only what they need, including on a phone at the packing bench.

**Non-goals** (stated up front, because they decide the design)

- No live M-Pesa integration. Payments arrive by pasted SMS text or CSV. I did not want to claim a Daraja integration I could not test here.
- One shop, one currency, one till. No multi-branch, no taxes, no supplier purchasing.
- Not a storefront. A sibling project, `duka-storefront`, is the customer-facing shop; this one stands alone.

## What I built

A full-stack TypeScript app: a Hono API on `node:sqlite` with Zod validation, and a React 19 front end with hand-written CSS and hand-written SVG charts. `npm run build` produces one server that also serves the built web app. It has a today dashboard, an orders board and table, inventory with a per-product ledger, a payments inbox, customers, and an end-of-day close with CSV exports.

![Payments inbox](screenshots/payments-inbox.png)

## Design decisions and trade-offs

**1. An append-only stock ledger, not a counter.** The obvious design is a `quantity` column that sales decrement. It is fast and wrong in a way you cannot see: when the number is off, nothing says why. I made on-hand quantity a sum over an append-only ledger of receive, sale, adjustment, return and stock-take rows. The database itself refuses `UPDATE` and `DELETE` on the table with triggers, and a `CHECK` stops a "sale" from adding stock. A stock-take is not "set quantity to 96"; it is a correction row of −4 with its reason. The cost is a `SUM` per read, which is nothing at this size and fixable later with a snapshot table. The benefit is that "why is this 3?" always has an answer. A randomised test runs 400 mixed movements and checks the derived number against an independent model after every step.

**2. Payments are suggested, never applied.** M-Pesa gives me an amount, a phone, a name and, if the customer typed it, a reference. I score each payment against open orders: a reference naming the order counts most, then the payer's phone, then an exact amount, then name overlap and timing. The score decides ordering and the badge a person sees (high, medium, low). It never decides whether money moves. Two plausible orders within ten points of each other make the match "ambiguous" and remove the one-click button. The alternative, auto-applying above a threshold, would be right most of the time and silently wrong the rest, and in finance the silent errors are the expensive ones. The cost is a click per payment. For a shop doing a few dozen payments a day I think that is the correct place to spend a human.

**3. Permissions enforced on the server, from one table.** `shared/permissions.ts` maps roles to permissions; the API checks them per route, and per move for order transitions (a cashier can cancel an unpaid order, only the owner can cancel a paid one). The UI imports the same table only to hide buttons. The packer endpoint returns a different, smaller shape with no prices, payments or phone numbers, so there is nothing to leak. A test runs a 30-row by 3-role matrix against the real HTTP app and fails if any cell differs from the declared table.

**4. Sessions as cookies with CSRF, not tokens in local storage.** Session tokens are random, stored only as a SHA-256 hash, sent in an `httpOnly`, `SameSite=Lax` cookie. State-changing requests must carry a per-session CSRF token header and, when an `Origin` header is present, it must match the host. Passwords use scrypt with the cost parameters stored beside each hash. An unknown username still runs one scrypt so timing does not reveal valid names.

**5. The end-of-day close as a control.** The close compares what the system expects with what a person counted: drawer cash against float plus cash takings, and the M-Pesa statement total against everything that arrived that day, matched or not. Variance requires a written note. A close is final: it cannot be edited or re-done. If money moves afterwards, the report shows drift against the frozen snapshot instead of rewriting it. It also reports how many payments were still unmatched at close, because a variance can be hidden inside an inbox nobody cleared.

**6. Integer shillings and snapshots.** Money is an integer everywhere, validated at the boundary, and the UI refuses decimals. Order lines copy the product's name and price at order time, so a later price change cannot rewrite history. Stock is reserved when the order is created (a "sale" ledger row) and returned if it is cancelled.

## How it is kept correct and safe

- **161 API integration tests** against an in-memory database through the real HTTP app (no mocks of my own code): the order state machine and its invalid moves, ledger invariants, matching scenarios (exact, partial, overpay, ambiguous, duplicate, unmatched), the role matrix, auth and rate limiting, and the close arithmetic.
- **34 web unit tests** for the board's keyboard moves, the payment card's confirm rules, chart maths and formatting, plus **2 Playwright tests**: login, create an order, confirm its payment from the inbox, mark it packed and see the takings change; and a packer being unable to reach money screens.
- Parameterised SQL only, output escaped by React, a strict CSP, CSV exports that neutralise spreadsheet formulas in text cells, and a double-payment guard: the same transaction code is ignored on re-import, and the same payer and amount within 30 minutes is flagged and needs an explicit tick.
- A few things I got wrong along the way and fixed: my first seed ran follow-up events out of order (confirmations stamped before their orders), which showed up as ten bogus "unmatched payments" on every closed day until I made the scheduler insert follow-ups in time order; and `2026-02-30` passed my first date check because JavaScript rolls it over.

## What I'd do differently, and what's next

- Cash on delivery. I made "paid before packing" a hard rule because it kept the state machine simple, but many shops take cash at the door. It needs an `on_delivery` payment term and a collected-by-rider step.
- A real Daraja callback endpoint behind a signature check, replacing paste and CSV, with the same inbox and the same human confirmation.
- Stock snapshots per day so ledger sums stay cheap at scale, and supplier purchase orders feeding the receive step.
- Staff management screens (today users are seeded) and password change.
- Offline-tolerant packing screen for patchy connections.

## Status

A portfolio build that runs locally on **synthetic sample data**: fake names, fake `0700 000 xxx` numbers, invented prices. Nothing is connected to M-Pesa or any third-party service, and the SMS format is illustrative, not verified against real messages. Single shop, single currency, SQLite. I have not load-tested it, and I make no claim about production use.
