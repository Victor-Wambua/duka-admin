import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { GATEWAY_ORIGIN, installFakeGateway } from './fakeGateway';
import type { FakeGateway } from './fakeGateway';
import { emptyReconciliation } from '../../server/gateway/stub';

let gw: FakeGateway;

test.beforeEach(async ({ page }) => {
  gw = await installFakeGateway(page);
  page.on('request', (r) => {
    const url = new URL(r.url());
    // Only the demo's own origin, and the gateway (stubbed here).
    expect(['127.0.0.1', 'localhost', '', new URL(GATEWAY_ORIGIN).hostname]).toContain(
      url.hostname,
    );
  });
});

async function signIn(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: /Amina Otieno/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
}

/** A fresh KES-90-ish pickup order for a made-up customer; returns its number with the drawer open. */
async function newOrder(page: Page, who: string, phone: string): Promise<string> {
  await page.getByRole('link', { name: 'Orders' }).click();
  await page.getByRole('button', { name: 'New order' }).click();
  const dialog = page.getByRole('dialog', { name: 'New order' });
  await dialog.getByPlaceholder('Search name or SKU').fill('bar soap');
  await dialog.getByRole('button', { name: /Bar soap \(Single bar\)/ }).click();
  await dialog.getByLabel('Handover').selectOption('pickup');
  await dialog.getByLabel('Customer name').fill(who);
  await dialog.getByLabel('Phone').fill(phone);
  await dialog.getByRole('button', { name: 'Create order' }).click();
  const drawer = page.getByRole('dialog', { name: /^Order D-\d+$/ });
  await expect(drawer).toBeVisible();
  const title = (await drawer.getByRole('heading', { level: 2 }).first().textContent()) ?? '';
  return /D-\d+/.exec(title)?.[0] ?? '';
}

async function requestPayment(page: Page, scenario: string) {
  const drawer = page.getByRole('dialog', { name: /^Order D-\d+$/ });
  await drawer.getByRole('button', { name: 'Request M-Pesa payment' }).click();
  const form = page.getByRole('dialog', { name: /^Request M-Pesa payment for D-/ });
  await form.getByLabel('Mock scenario (demo only)').selectOption(scenario);
  await form.getByRole('button', { name: 'Send request' }).click();
  await expect(form).toBeHidden();
  return drawer;
}

test('request a payment: pending, then succeeded with a receipt, recorded once on the order', async ({
  page,
}) => {
  await signIn(page);
  const number = await newOrder(page, 'Gateway Success', '0700 000 780');
  const drawer = page.getByRole('dialog', { name: /^Order D-\d+$/ });

  await drawer.getByRole('button', { name: 'Request M-Pesa payment' }).click();
  const form = page.getByRole('dialog', { name: `Request M-Pesa payment for ${number}` });
  // Prefilled from the order, with the balance as the amount, and honest about what is simulated.
  await expect(form.getByLabel('Customer phone')).toHaveValue('0700 000 780');
  await expect(form.getByLabel('Amount (KES)')).toHaveValue(/^\d+$/);
  await expect(form).toContainText('Nothing is sent to a phone and no real money moves');
  await expect(form.getByLabel('Mock scenario (demo only)')).toBeVisible();
  await form.getByRole('button', { name: 'Send request' }).click();
  await expect(form).toBeHidden();

  // Live status in the order.
  await expect(
    drawer.getByText(/Waiting for the customer to approve on their phone/),
  ).toBeVisible();
  await expect(
    drawer.getByText(/Succeeded\. Receipt MOCKOK\d+\. Recorded on this order\./),
  ).toBeVisible({ timeout: 15_000 });
  await expect(drawer.getByText('Payments applied')).toBeVisible();
  await expect(drawer.getByRole('row', { name: /Balance/ })).toContainText('KES 0');
  await expect(drawer.getByText('Paid', { exact: true }).first()).toBeVisible();

  // What was sent: the order number as the reference, an Idempotency-Key, the publishable key.
  const create = gw.seen.find((s) => s.method === 'POST' && s.path === '/v1/payments');
  expect(create?.body).toMatchObject({
    reference: number,
    phone: '254700000780',
    scenario: 'success',
  });
  expect((create?.headers['idempotency-key'] ?? '').length).toBeGreaterThanOrEqual(8);
  expect(create?.headers.authorization).toBe('Bearer pk_sandbox_duka_demo_4f9c2a7e');
  expect(gw.seen.filter((s) => s.method === 'POST' && s.path === '/v1/payments')).toHaveLength(1);

  // Reload: still one payment on the order, however many times it was polled.
  await page.waitForTimeout(1200);
  await drawer.getByRole('button', { name: 'Close' }).click();
  await page.reload();
  await page.getByRole('link', { name: 'Orders' }).click();
  await page
    .getByRole('listitem', { name: new RegExp(number) })
    .first()
    .click();
  const again = page.getByRole('dialog', { name: `Order ${number}` });
  await expect(
    again.getByText(/Succeeded\. Receipt MOCKOK\d+\. Recorded on this order\./),
  ).toBeVisible();
  await expect(again.locator('.plain-list li')).toHaveCount(1);
  // The Request button is gone: nothing is owed.
  await expect(again.getByRole('button', { name: 'Request M-Pesa payment' })).toHaveCount(0);
});

test('a failed request says why, takes no money, and can be asked again', async ({ page }) => {
  await signIn(page);
  await newOrder(page, 'Gateway Failure', '0700 000 781');
  const drawer = await requestPayment(page, 'insufficient_funds');
  await expect(
    drawer.getByText(
      /Failed: The balance is insufficient for the transaction\. No money was taken\./,
    ),
  ).toBeVisible({ timeout: 15_000 });
  await expect(drawer.getByRole('row', { name: /Balance/ })).not.toContainText('KES 0');
  await expect(drawer.getByRole('button', { name: 'Request M-Pesa payment' })).toBeEnabled();
  expect(gw.stub.payments.size).toBe(1);
});

test('a payment that needs review is not recorded, and lands in the exceptions with next steps', async ({
  page,
}) => {
  await signIn(page);
  const number = await newOrder(page, 'Gateway Review', '0700 000 782');
  const drawer = await requestPayment(page, 'late_success');
  await expect(drawer.getByText(/Needs review: .* It was not recorded\./)).toBeVisible({
    timeout: 15_000,
  });
  await expect(drawer.getByRole('row', { name: /Balance/ })).not.toContainText('KES 0');
  await drawer.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('link', { name: 'Payments' }).click();
  await page.getByRole('tab', { name: /^Gateway/ }).click();
  const exceptions = page.getByRole('region', { name: /^Needs a person/ });
  await expect(exceptions).toBeVisible();
  const card = exceptions.locator('li.pcard').filter({ hasText: number });
  await expect(card).toContainText('Needs review');
  await expect(card).toContainText('after the gateway had already given up');
  await expect(card.getByText('What to do')).toBeVisible();
  // Never offered for one-click recording.
  await expect(page.getByRole('button', { name: /^Record on / })).toHaveCount(0);

  // A person deals with it by hand and dismisses it with a reason.
  await card.getByRole('button', { name: 'Dismiss' }).click();
  const dlg = page.getByRole('dialog', { name: /^Dismiss/ });
  await dlg.getByLabel('Reason (required)').fill('Checked the statement, no money arrived');
  await dlg.getByRole('button', { name: 'Dismiss' }).click();
  await expect(exceptions).toBeHidden();
});

test('the Gateway feed matches by exact reference and shows other references as not for this shop', async ({
  page,
}) => {
  await signIn(page);
  const number = await newOrder(page, 'Gateway Feed', '0700 000 783');
  await page
    .getByRole('dialog', { name: /^Order D-/ })
    .getByRole('button', { name: 'Close' })
    .click();

  const mine = gw.stub.add({
    reference: number,
    amount: 90,
    status: 'succeeded',
    mpesa_receipt: 'MOCKFEED01',
  });
  gw.stub.add({
    reference: 'DUKA-7K3Q9X',
    amount: 250,
    status: 'succeeded',
    mpesa_receipt: 'MOCKFEED02',
  });
  expect(mine.reference).toBe(number);

  await page.getByRole('link', { name: 'Payments' }).click();
  await page.getByRole('tab', { name: /^Gateway/ }).click();
  await expect(page.getByRole('note')).toContainText('Mock Daraja. No real money moves.');
  await expect(page.getByRole('note')).toContainText('publishable read-and-create key');

  const unmatched = page.getByRole('region', { name: /^Not for this shop/ });
  const stranger = unmatched.locator('li.pcard').filter({ hasText: 'DUKA-7K3Q9X' });
  await expect(stranger).toContainText('No order with this reference in this shop.');
  await expect(stranger.getByRole('button', { name: 'Dismiss' })).toBeVisible();
  await expect(stranger.getByRole('button', { name: /^Record on / })).toHaveCount(0);

  const ready = page.getByRole('region', { name: /^Ready to record/ });
  const match = ready.locator('li.pcard').filter({ hasText: number });
  await expect(match).toContainText('Exact reference match');
  await expect(match).toContainText('High confidence');
  await match.getByRole('button', { name: `Record on ${number}` }).click();
  await expect(ready).toBeHidden();

  // Dismiss the stranger: it is gone from the list, and the order shows the payment.
  await stranger.getByRole('button', { name: 'Dismiss' }).click();
  const dlg = page.getByRole('dialog', { name: /^Dismiss/ });
  await dlg.getByLabel('Reason (required)').fill('Made on the storefront demo');
  await dlg.getByRole('button', { name: 'Dismiss' }).click();
  await expect(unmatched).toBeHidden();

  await page.getByRole('link', { name: 'Orders' }).click();
  await page
    .getByRole('listitem', { name: new RegExp(number) })
    .first()
    .click();
  const drawer = page.getByRole('dialog', { name: `Order ${number}` });
  await expect(drawer.locator('.mono', { hasText: 'M-Pesa MOCKFEED01' })).toBeVisible();
});

test('the day close shows the gateway reconciliation and warns about unresolved exceptions', async ({
  page,
}) => {
  gw.stub.reconciliationFor = (date) => {
    const r = emptyReconciliation(date);
    r.totals = { count: 4, amount_kes: 640 };
    r.by_status.succeeded = { count: 2, amount_kes: 300 };
    r.by_status.failed = { count: 1, amount_kes: 90 };
    r.by_status.needs_review = { count: 1, amount_kes: 250 };
    r.exceptions = [
      {
        type: 'late_success',
        payment_id: 'pay_recon000001',
        reference: 'DUKA-9X8Y7Z',
        amount: 250,
        status: 'needs_review',
      },
    ];
    return r;
  };
  gw.stub.add({
    reference: 'DUKA-9X8Y7Z',
    amount: 250,
    status: 'needs_review',
    flags: ['late_success'],
  });
  // The exception names a payment id the stub must know, so register it under that id.
  gw.stub.payments.set('pay_recon000001', {
    ...[...gw.stub.payments.values()][0]!,
    id: 'pay_recon000001',
  });

  await signIn(page);
  await page.getByRole('link', { name: 'Reports' }).click();
  const card = page.getByRole('region', { name: /^Payments gateway,/ });
  await expect(card).toContainText('Ledger balanced');
  await expect(card.getByRole('row', { name: /Succeeded/ })).toContainText('KES 300');
  await expect(card.getByRole('row', { name: /Failed/ })).toContainText('1');
  await expect(card.getByRole('row', { name: /All payments/ })).toContainText('KES 640');
  await expect(card).toContainText('Paid after the deadline');
  await expect(card).toContainText('not an order in this shop');
  await expect(card).toContainText('1 unresolved gateway exception');

  // The close warns and will not go ahead until a person acknowledges it.
  await page.getByLabel('Cash counted in the drawer (KES)').fill('7000');
  await page.getByLabel('M-Pesa total on the till statement (KES)').fill('9000');
  await page
    .getByLabel('What do you think happened?')
    .fill('Counted by the demo visitor')
    .catch(() => undefined);
  const unmatched = page.getByLabel(/Close anyway with \d+ unmatched payments/);
  if (await unmatched.isVisible()) await unmatched.check();
  const close = page.getByRole('button', { name: 'Close the day' });
  await expect(close).toBeDisabled();
  await page.getByLabel('Close anyway with 1 unresolved gateway exception').check();
  await expect(close).toBeEnabled();
  await close.click();
  await expect(page.getByRole('heading', { name: /^Closed by Amina Otieno/ })).toBeVisible();
});

test('when the gateway cannot be reached the app says so and keeps working', async ({ page }) => {
  await signIn(page);
  const number = await newOrder(page, 'Gateway Offline', '0700 000 784');
  gw.stub.offline = true;
  await page
    .getByRole('dialog', { name: /^Order D-/ })
    .getByRole('button', { name: 'Request M-Pesa payment' })
    .click();
  const form = page.getByRole('dialog', { name: `Request M-Pesa payment for ${number}` });
  await form.getByRole('button', { name: 'Send request' }).click();
  await expect(form.getByRole('alert')).toContainText('could not be reached');
  await form.getByRole('button', { name: 'Cancel' }).click();

  // Cash still works, and the Gateway tab explains instead of failing.
  await page
    .getByRole('dialog', { name: /^Order D-/ })
    .getByRole('button', { name: 'Record payment' })
    .click();
  await expect(
    page.getByRole('dialog', { name: /^Order D-/ }).getByRole('row', { name: /Balance/ }),
  ).toContainText('KES 0');
  await page
    .getByRole('dialog', { name: /^Order D-/ })
    .getByRole('button', { name: 'Close' })
    .click();
  await page.getByRole('link', { name: 'Payments' }).click();
  await page.getByRole('tab', { name: /^Gateway/ }).click();
  await expect(page.getByText(/cannot be reached/i).first()).toBeVisible();
});
