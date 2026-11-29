import { expect, test } from '@playwright/test';
import { product } from '../fixtures/catalog.mjs';

const warehouseId = '55555555-5555-4555-8555-555555555555';
const variant = product.variants[0]!;

test('warehouse manager creates a warehouse and corrects stock by reason', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        email: 'warehouse@example.test',
        permissions: [
          'inventory.read',
          'inventory.adjust',
          'warehouses.manage',
        ],
      },
    }),
  );
  let warehouses: { id: string; code: string; name: string }[] = [];
  let onHand = 3;
  const reserved = 1;
  await page.route('**/api/v1/admin/inventory?*', (route) =>
    route.fulfill({
      json: {
        warehouses: warehouses.map((w) => ({
          ...w,
          onHand,
          reserved,
          positions: 1,
        })),
        total: 1,
        items: [
          {
            productId: product.id,
            name: product.translations.ru.name,
            image: null,
            variants: [
              {
                id: variant.id,
                sku: variant.sku,
                name: variant.name,
                balances: warehouses.map((w) => ({
                  warehouseId: w.id,
                  onHand,
                  reserved,
                })),
              },
            ],
          },
        ],
      },
    }),
  );
  await page.route('**/api/v1/admin/warehouses', async (route) => {
    const body = route.request().postDataJSON();
    const created = { id: warehouseId, ...body, active: true };
    warehouses = [created];
    await route.fulfill({ status: 201, json: created });
  });
  const adjustments: Record<string, unknown>[] = [];
  await page.route('**/api/v1/admin/inventory/adjustments', async (route) => {
    expect(route.request().headers()['idempotency-key']).toMatch(
      /^[0-9a-f-]{36}$/i,
    );
    const body = route.request().postDataJSON();
    adjustments.push(body);
    onHand += body.delta;
    await route.fulfill({ json: { onHand, reserved, replayed: false } });
  });

  await page.goto('http://127.0.0.1:4173');
  await page.getByRole('button', { name: 'Склады и остатки' }).click();
  await expect(
    page.getByText('Складов пока нет.', { exact: false }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Новый склад' }).click();
  await page.getByLabel('Код').fill('chisinau');
  await page.getByLabel('Название').fill('Кишинёв, основной склад');
  await page.getByRole('button', { name: 'Создать склад' }).click();
  await expect(page.getByText('Склад создан.')).toBeVisible();
  await expect(
    page.getByRole('article', { name: 'Склад Кишинёв, основной склад' }),
  ).toContainText('Основной склад');

  // Receipt: what happened first, then how many; the button says what it does
  await page
    .getByRole('button', {
      name: `Изменить остаток: ${product.translations.ru.name}`,
    })
    .click();
  await page.getByRole('button', { name: 'Больше' }).click();
  await page.getByRole('button', { name: 'Принять', exact: true }).click();
  await expect(page.getByText('было 3, стало 5')).toBeVisible();
  expect(adjustments.at(-1)).toEqual({
    warehouseId,
    variantId: variant.id,
    delta: 2,
    reason: 'Приёмка',
  });

  // Write-off cannot touch what is reserved for orders: 5 on hand, 1 reserved
  await page
    .getByRole('button', {
      name: `Изменить остаток: ${product.translations.ru.name}`,
    })
    .click();
  await page.getByRole('radio', { name: /Брак/ }).click();
  for (let i = 0; i < 6; i++)
    await page.getByRole('button', { name: 'Больше' }).click();
  await expect(page.getByText('Свободно 4 шт')).toBeVisible();
  await page.getByRole('button', { name: 'Списать', exact: true }).click();
  await expect(page.getByText('было 5, стало 1')).toBeVisible();
  expect(adjustments.at(-1)).toMatchObject({ delta: -4, reason: 'Брак' });

  // Recount records the real number, never below the reserve
  await page
    .getByRole('button', {
      name: `Изменить остаток: ${product.translations.ru.name}`,
    })
    .click();
  await page.getByRole('radio', { name: /Пересчёт/ }).click();
  await expect(
    page.getByRole('button', { name: 'Без изменений' }),
  ).toBeDisabled();
  await page.getByRole('button', { name: 'Больше' }).click();
  await page.getByRole('button', { name: 'Записать', exact: true }).click();
  await expect(page.getByText('было 1, стало 2')).toBeVisible();
  expect(adjustments.at(-1)).toMatchObject({ delta: 1, reason: 'Пересчёт' });
});

test('stock reader sees the table without the editor', async ({ page }) => {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: { email: 'reader@example.test', permissions: ['inventory.read'] },
    }),
  );
  const asked: URL[] = [];
  await page.route('**/api/v1/admin/inventory?*', (route) => {
    asked.push(new URL(route.request().url()));
    return route.fulfill({
      json: {
        warehouses: [
          {
            id: warehouseId,
            code: 'chisinau',
            name: 'Кишинёв, основной склад',
            onHand: 0,
            reserved: 0,
            positions: 0,
          },
        ],
        total: 1,
        items: [
          {
            productId: product.id,
            name: product.translations.ru.name,
            image: null,
            variants: [
              {
                id: variant.id,
                sku: variant.sku,
                name: variant.name,
                balances: [],
              },
            ],
          },
        ],
      },
    });
  });
  await page.goto('http://127.0.0.1:4173');
  const table = page.getByRole('table');
  await expect(table.getByText(variant.sku)).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Изменить остаток/ }),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Новый склад' })).toHaveCount(
    0,
  );
  await page.getByLabel('Поиск товара').fill('DADAN');
  await page.getByLabel('Поиск товара').press('Enter');
  await expect.poll(() => asked.at(-1)?.searchParams.get('q')).toBe('DADAN');
});
