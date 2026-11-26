import { expect, test } from '@playwright/test';

/** An M-Pesa message in the documented (synthetic) format, timestamped a minute ago in Nairobi time. */
function smsFor(code: string, amount: number, ref: string): string {
  const d = new Date(Date.now() - 60_000 + 3 * 3_600_000);
  const h = d.getUTCHours();
  const time = `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
  const date = `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${String(d.getUTCFullYear()).slice(2)}`;
  return `${code} Confirmed. You have received Ksh${amount}.00 from E2E CUSTOMER 0700000777 on ${date} at ${time}. Account Number ${ref}. New business balance is Ksh9,999.00.`;
}

test('login, take an order, confirm its M-Pesa payment, pack it, and see the takings', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Amina Otieno/ }).click();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

  const mpesaBefore = Number(await page.getByTestId('takings-mpesa').getAttribute('data-value'));
  const totalBefore = Number(await page.getByTestId('takings-total').getAttribute('data-value'));

  // 1. Create a WhatsApp order for pickup: one bar of soap, KES 85.
  await page.getByRole('link', { name: 'Orders' }).click();
  await page.getByRole('button', { name: 'New order' }).click();
  const dialog = page.getByRole('dialog', { name: 'New order' });
  await dialog.getByPlaceholder('Search name or SKU').fill('bar soap');
  await dialog.getByRole('button', { name: /Bar soap \(Single bar\)/ }).click();
  await dialog.getByLabel('Handover').selectOption('pickup');
  await dialog.getByLabel('Customer name').fill('E2E Customer');
  await dialog.getByLabel('Phone').fill('0700 000 777');
  await dialog.getByRole('button', { name: 'Create order' }).click();

  const drawer = page.getByRole('dialog', { name: /^Order D-\d+$/ });
  await expect(drawer).toBeVisible();
  const number = (await drawer.getByRole('heading', { level: 2 }).innerText()).replace(
    'Order ',
    '',
  );
  await expect(drawer.getByText('KES 85').first()).toBeVisible();
  await drawer.getByRole('button', { name: 'Close' }).click();

  // 2. The customer's M-Pesa message arrives; paste it into the inbox.
  await page.getByRole('link', { name: 'Payments' }).click();
  await page.getByRole('button', { name: 'Add payments' }).click();
  const add = page.getByRole('dialog', { name: 'Add M-Pesa payments' });
  await add.getByLabel('Messages').fill(smsFor('SE2ETEST01', 85, number));
  await add.getByRole('button', { name: 'Add to inbox' }).click();
  await expect(add.getByRole('status')).toContainText('1 added');
  await add.getByRole('button', { name: 'Done' }).click();

  // 3. It is matched with high confidence, but only a click applies it.
  const card = page.getByRole('listitem').filter({ hasText: 'SE2ETEST01' });
  await expect(card.getByText('High confidence')).toBeVisible();
  await expect(card.getByText('Exact amount')).toBeVisible();
  await card.getByRole('button', { name: `Confirm to ${number}` }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Order is paid' })).toBeVisible();
  await expect(card).toHaveCount(0);

  // 4. The order is now in the Paid column; mark it packed.
  await page.getByRole('link', { name: 'Orders' }).click();
  const paidCol = page.getByRole('region', { name: /^Paid/ });
  const orderCard = paidCol.getByRole('listitem', { name: new RegExp(number) });
  await expect(orderCard).toBeVisible();
  await orderCard.getByRole('button', { name: 'Mark packed' }).click();
  await expect(
    page
      .getByRole('region', { name: /^Packed/ })
      .getByRole('listitem', { name: new RegExp(number) }),
  ).toBeVisible();

  // 5. Today's takings include the KES 85.
  await page.getByRole('link', { name: 'Today' }).click();
  await expect(page.getByTestId('takings-mpesa')).toHaveAttribute(
    'data-value',
    String(mpesaBefore + 85),
  );
  await expect(page.getByTestId('takings-total')).toHaveAttribute(
    'data-value',
    String(totalBefore + 85),
  );
});

test('a packer sees only the packing queue and no money', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Chege Kamau/ }).click();
  await expect(page.getByRole('heading', { name: 'Packing queue' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Payments' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Reports' })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('KES');
  // Typing another page into the address bar bounces back to the queue.
  await page.goto('/#/payments');
  await expect(page.getByRole('heading', { name: 'Packing queue' })).toBeVisible();
});
