import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { GATEWAY_ORIGIN, installFakeGateway } from './fakeGateway';

async function signIn(page: Page, name: RegExp = /Amina Otieno/) {
  await page.goto('/');
  await page.getByRole('button', { name }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  // The gateway is stubbed in every test: nothing reaches the network. The only requests that may
  // leave the page's own origin are to the gateway's origin, and those are answered by the stub.
  await installFakeGateway(page);
  page.on('request', (r) => {
    const url = new URL(r.url());
    expect(['127.0.0.1', 'localhost', '', new URL(GATEWAY_ORIGIN).hostname]).toContain(
      url.hostname,
    );
  });
});

test('the notice, the guide and the Reset button', async ({ page }) => {
  await page.goto('/');
  const banner = page.getByRole('banner');
  await expect(banner).toContainText('Static demo. The shop is invented and stays in your browser');
  await expect(banner).toContainText('mock Daraja: no real money moves');
  await expect(banner.getByRole('link', { name: 'source and README' })).toHaveAttribute(
    'href',
    'https://github.com/Victor-Wambua/duka-admin',
  );

  await banner.getByRole('button', { name: 'How this demo works' }).click();
  const guide = page.getByRole('dialog', { name: 'How this demo works' });
  await expect(guide).toContainText('The real code, running in your browser');
  await expect(guide.getByRole('link', { name: 'Duka Storefront' })).toHaveAttribute(
    'href',
    'https://victor-wambua.github.io/duka-storefront/',
  );
  await page.keyboard.press('Escape');
  await expect(guide).toBeHidden();
});

test('take an order, see the stock ledger, match M-Pesa messages and close the day', async ({
  page,
}) => {
  await signIn(page);

  // 1. Take an order for one bar of soap.
  await page.getByRole('link', { name: 'Orders' }).click();
  await page.getByRole('button', { name: 'New order' }).click();
  const dialog = page.getByRole('dialog', { name: 'New order' });
  await dialog.getByPlaceholder('Search name or SKU').fill('bar soap');
  await dialog.getByRole('button', { name: /Bar soap \(Single bar\)/ }).click();
  await dialog.getByLabel('Handover').selectOption('pickup');
  await dialog.getByLabel('Customer name').fill('Demo Visitor');
  await dialog.getByLabel('Phone').fill('0700 000 778');
  await dialog.getByRole('button', { name: 'Create order' }).click();
  const drawer = page.getByRole('dialog', { name: /^Order D-\d+$/ });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Close' }).click();

  // 2. The stock ledger has a new sale line for it.
  await page.getByRole('link', { name: 'Inventory' }).click();
  await page
    .getByPlaceholder(/Search/)
    .first()
    .fill('bar soap');
  await page.getByRole('button', { name: 'Ledger for Bar soap (Single bar)' }).click();
  const ledger = page.getByRole('dialog', { name: /Ledger: Bar soap/ });
  await expect(ledger.getByText('Sale').first()).toBeVisible();
  await ledger.getByRole('button', { name: 'Close' }).click();

  // 3. Load the generated sample messages: one clean match, one ambiguous, one unmatched.
  await page.getByRole('banner').getByRole('button', { name: 'How this demo works' }).click();
  const guide = page.getByRole('dialog', { name: 'How this demo works' });
  const samples = await guide.getByLabel('Messages to paste, one per line').inputValue();
  expect(samples.split('\n')).toHaveLength(3);
  await page.keyboard.press('Escape');

  await page.getByRole('link', { name: 'Payments' }).click();
  await page.getByRole('button', { name: 'Add payments' }).click();
  const add = page.getByRole('dialog', { name: 'Add M-Pesa payments' });
  await add.getByLabel('Messages').fill(samples);
  await add.getByRole('button', { name: 'Add to inbox' }).click();
  await expect(add.getByRole('status')).toContainText('3 added');
  await add.getByRole('button', { name: 'Done' }).click();

  const lines = samples.split('\n');
  const cardFor = (i: number) =>
    page.getByRole('listitem').filter({ hasText: (lines[i] as string).slice(0, 10) });
  await expect(cardFor(1)).toContainText('Could be several orders');
  await expect(cardFor(2)).toContainText('No matching order');

  // The matched one names its order and is confirmed with one click; nothing happens before that.
  const card = cardFor(0);
  await expect(card.getByText('Exact amount')).toBeVisible();
  await card.getByRole('button', { name: /^Confirm to D-/ }).click();
  await expect(card).toHaveCount(0);

  // 4. End-of-day close: counted figures against what the system expected.
  await page.getByRole('link', { name: 'Reports' }).click();
  await page.getByLabel('Cash counted in the drawer (KES)').fill('7000');
  await page.getByLabel('M-Pesa total on the till statement (KES)').fill('9000');
  await expect(page.getByText(/variance/i).first()).toBeVisible();
  await page.getByLabel('What do you think happened?').fill('Counted by the demo visitor');
  const ack = page.getByLabel(/Close anyway with \d+ unmatched payments/);
  if (await ack.isVisible()) await ack.check();
  await page.getByRole('button', { name: 'Close the day' }).click();
  await expect(page.getByRole('heading', { name: /^Closed by Amina Otieno/ })).toBeVisible();
});

test('changes survive a reload, and Reset brings the sample shop back', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Orders' }).click();
  await page.getByRole('button', { name: 'New order' }).click();
  const dialog = page.getByRole('dialog', { name: 'New order' });
  await dialog.getByPlaceholder('Search name or SKU').fill('bar soap');
  await dialog.getByRole('button', { name: /Bar soap \(Single bar\)/ }).click();
  await dialog.getByLabel('Handover').selectOption('pickup');
  await dialog.getByLabel('Customer name').fill('Reload Tester');
  await dialog.getByLabel('Phone').fill('0700 000 779');
  await dialog.getByRole('button', { name: 'Create order' }).click();
  await page
    .getByRole('dialog', { name: /^Order D-/ })
    .getByRole('button', { name: 'Close' })
    .click();

  // Wait for the debounced save, then reload: still signed in and the new customer is there.
  await page.waitForTimeout(1200);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Orders' })).toBeVisible();
  await page.getByRole('link', { name: 'Customers' }).click();
  await expect(page.getByRole('main')).toContainText('Reload Tester');

  await page.getByRole('banner').getByRole('button', { name: 'Reset data' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reset data' }).click();
  await page.getByRole('button', { name: /Amina Otieno/ }).click();
  await page.getByRole('link', { name: 'Customers' }).click();
  await expect(page.getByRole('main')).not.toContainText('Reload Tester');
});

test('a packer sees only the packing queue and no money', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Chege Kamau/ }).click();
  await expect(page.getByRole('heading', { name: 'Packing queue' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Payments' })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('KES');
});

test('after one visit it opens with the network off', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Amina Otieno/ })).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload(); // now controlled by the worker
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('button', { name: /Amina Otieno/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
});
