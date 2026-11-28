import { useEffect, useRef, useState } from 'react';
import { Dialog } from '../../web/src/ui/Dialog';
import type { Demo } from './runtime';
import type { Sample } from './samples';

export const REPO = 'https://github.com/Victor-Wambua/duka-admin';
export const STOREFRONT = 'https://victor-wambua.github.io/duka-storefront/';

export function DemoBar({ demo }: { demo: Demo }) {
  const [guide, setGuide] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const bar = useRef<HTMLElement>(null);

  // The sidebar sticks below this bar, so publish its height.
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const set = () =>
      document.documentElement.style.setProperty('--demo-bar-h', `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <>
      <header className="demo-bar" ref={bar}>
        <p>
          <strong>Static demo.</strong> The shop is invented and stays in your browser. M-Pesa
          requests and the payments feed go to a live gateway running a mock Daraja: no real money
          moves and no phone is prompted. The real project is a Hono and SQLite server:{' '}
          <a href={REPO}>source and README</a>.
        </p>
        <div className="demo-bar-actions">
          <button type="button" className="btn" onClick={() => setGuide(true)}>
            How this demo works
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setConfirmReset(true)}>
            Reset data
          </button>
        </div>
      </header>
      <Guide demo={demo} open={guide} onClose={() => setGuide(false)} />
      <Dialog
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        title="Reset the demo shop?"
        footer={
          <>
            <button type="button" className="btn" onClick={() => setConfirmReset(false)}>
              Keep my changes
            </button>
            <button type="button" className="btn btn-danger" onClick={() => void demo.reset()}>
              Reset data
            </button>
          </>
        }
      >
        <p>
          This deletes the orders, payments and closes you added in this browser and loads the
          sample shop again. Payments you already requested stay at the gateway.
        </p>
      </Dialog>
    </>
  );
}

export function DemoFooter() {
  return (
    <footer className="demo-foot">
      <p>
        Duka Admin by Victor Wambua. MIT licence. <a href={REPO}>Source and README</a>
        {' · '}
        <a href={`${REPO}/blob/main/docs/CASE-STUDY.md`}>Case study</a>
        {' · '}
        Companion demo, the customer-facing shop on invented data:{' '}
        <a href={STOREFRONT}>Duka Storefront</a>
        {' · '}
        <a href="./THIRD-PARTY-NOTICES.txt">Third-party notices</a>
      </p>
    </footer>
  );
}

function SampleBox({ samples }: { samples: Sample[] }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState('');
  const text = samples.map((s) => s.sms).join('\n');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('Copied. Paste it into the box on the Payments page.');
    } catch {
      area.current?.select();
      setCopied('Select the text and copy it with your keyboard.');
    }
  };
  return (
    <div className="demo-samples">
      <ul>
        {samples.map((s) => (
          <li key={s.sms}>{s.label}</li>
        ))}
      </ul>
      <label htmlFor="demo-sample-text">Messages to paste, one per line</label>
      <textarea
        id="demo-sample-text"
        ref={area}
        className="textarea"
        readOnly
        rows={6}
        value={text}
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="demo-copy">
        <button type="button" className="btn" onClick={() => void copy()}>
          Copy messages
        </button>
        <span role="status">{copied}</span>
      </div>
    </div>
  );
}

function Guide({ demo, open, onClose }: { demo: Demo; open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="How this demo works" variant="wide">
      <GuideBody demo={demo} />
    </Dialog>
  );
}

/** Mounted only while the dialog is open, so the sample messages are built from the shop as it is right now. */
function GuideBody({ demo }: { demo: Demo }) {
  const [samples] = useState<Sample[]>(() => demo.samples());
  return (
    <>
      <section className="demo-sec">
        <h3>What you are using</h3>
        <p>
          The real code, running in your browser. The React app, the Hono API, the order, payment
          and stock rules and the SQL schema are the files in this repository. A small adapter swaps
          the Node database for SQLite compiled to WebAssembly (sql.js), and the page answers the
          app&rsquo;s <code>/api</code> calls by passing them to the Hono app directly. The only
          server involved is the payments gateway, which the in-browser app calls over HTTPS.
        </p>
      </section>

      <section className="demo-sec">
        <h3>Real and simulated</h3>
        <dl className="demo-dl">
          <div>
            <dt>Real</dt>
            <dd>
              Order state machine, stock ledger and its append-only triggers, M-Pesa text parser and
              matching, end-of-day maths, role checks, CSRF token, login throttling, scrypt password
              check (N=16384) and SHA-256 session hashing. The server&rsquo;s API tests also pass
              against this SQLite build, with the same assertions. The payments gateway is real and
              live: its API, idempotency keys, payment states, double-entry ledger and
              reconciliation. Request M-Pesa payment, the Gateway feed and the gateway figures on
              the day close are real calls to it, and a payment it reports as succeeded is recorded
              through the same code path as any other confirmed payment.
            </dd>
          </div>
          <div>
            <dt>Simulated</dt>
            <dd>
              There is no network hop, so no HTTP headers or TLS. The cookie jar is a few lines in
              the page. The database file lives in this browser&rsquo;s IndexedDB. Because you
              control the page, sign-in and roles protect nothing here; on the real server they sit
              behind HTTP. The gateway runs a mock Daraja: Safaricom&rsquo;s side, the
              customer&rsquo;s phone and the money are simulated, so no prompt is sent and no real
              money moves. The key in this static page is a publishable read-and-create key (public
              by design, capped at KES 1,000 a payment, phone numbers come back masked); a
              production back office would hold a secret key on its server.
            </dd>
          </div>
          <div>
            <dt>Not shown</dt>
            <dd>
              A real Safaricom connection (the gateway has a sandbox mode, but this demo uses its
              mock), several people using one shop at once, backups. Payments can still be pasted as
              text or CSV, as before.
            </dd>
          </div>
        </dl>
      </section>

      <section className="demo-sec">
        <h3>Try this</h3>
        <ol className="demo-steps">
          <li>
            Sign in as Amina (owner). Today shows takings, low stock and the sales chart for the
            sample shop.
          </li>
          <li>
            Orders, then New order (press <kbd>n</kbd>). Pick a customer and two products, then
            save. The order appears in the New column.
          </li>
          <li>
            Inventory, open the product you sold. The stock ledger has a new sale line and on-hand
            has dropped. Entries cannot be edited, only added to.
          </li>
          <li>
            Payments. The inbox already holds a partial payment, an overpayment, a double payment,
            an ambiguous one and unmatched ones. Paste the sample messages below to add more, then
            confirm a match. Nothing is applied until you confirm.
          </li>
          <li>
            Open an order that still has a balance and choose Request M-Pesa payment. Pick a mock
            scenario (the customer pays, enters the wrong PIN, cancels and so on), send it, and
            watch the status change in the order. A success is recorded on the order for you.
            Scenarios that need a person show up under Payments, Gateway.
          </li>
          <li>
            Payments, Gateway shows what the gateway has seen. A payment whose reference is an order
            number in this shop is offered for one-click recording; anything else, such as a payment
            made on the Duka Storefront demo, is shown as not for this shop.
          </li>
          <li>
            Reports, End-of-day close. Count the cash and M-Pesa, add a note if the variance is not
            zero, and close the day to see expected against counted, next to the gateway&rsquo;s own
            totals and exceptions.
          </li>
        </ol>
        <p>
          Sign in as Chege (packer) to see the phone-friendly packing queue with no prices, or as
          Brian (cashier) to see what a cashier cannot reach. The password is <code>duka-demo</code>
          ; the buttons on the sign-in page fill it in.
        </p>
      </section>

      <section className="demo-sec">
        <h3>Sample M-Pesa messages</h3>
        <p>
          Invented, generated from the orders that are open right now, and checked with the
          project&rsquo;s own parser and matcher before they are shown.
        </p>
        {samples.length ? (
          <SampleBox samples={samples} />
        ) : (
          <p>No open orders to build samples from. Create an order first.</p>
        )}
      </section>

      <section className="demo-sec">
        <h3>Your data</h3>
        <p>
          {demo.persistence() === 'saved'
            ? 'Changes are saved in this browser (IndexedDB). The shop is never uploaded.'
            : 'This browser blocked storage, so a reload starts over. The shop is never uploaded.'}{' '}
          What does leave the page is each M-Pesa request (the amount, the order number as the
          reference, and the phone number you type, so use a made-up one) and the reads of the
          gateway&rsquo;s feed and reconciliation. The demo merchant is shared by everyone trying
          the demos, so you may see other people&rsquo;s test payments. The sample shop is built
          relative to today, so it is regenerated on the first visit of each day. Use Reset data in
          the bar at the top to start again now.
        </p>
      </section>

      <section className="demo-sec">
        <h3>Run the real thing</h3>
        <pre className="demo-code">{`git clone ${REPO}.git
cd duka-admin
npm ci
npm run seed
npm run dev`}</pre>
        <p>
          Needs Node 22.13 or newer. The API runs on port 4220 and the web app on{' '}
          <code>http://localhost:4221</code>.
        </p>
      </section>

      <section className="demo-sec">
        <h3>Related</h3>
        <p>
          <a href={STOREFRONT}>Duka Storefront</a> is the companion demo: the customer-facing shop,
          also on invented data.
        </p>
      </section>
    </>
  );
}
