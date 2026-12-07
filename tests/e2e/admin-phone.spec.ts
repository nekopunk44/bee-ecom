import { expect, test, type Page } from '@playwright/test';
import { metadata, product } from '../fixtures/catalog.mjs';

// Админка на телефоне: каждый раздел открывается, его главное действие доступно,
// и ничего не вылезает за правый край экрана.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const ORDER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const warehouseId = '55555555-5555-4555-8555-555555555555';
const variant = product.variants[0]!;

async function signIn(page: Page, permissions: string[]) {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({ json: { email: 'manager@example.test', permissions } }),
  );
}

/** Ни один элемент рабочей области не выходит за край экрана. */
async function expectFitsPhone(page: Page) {
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll('main *')]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return (
          box.width > 0 &&
          (box.right > innerWidth + 1 || box.left < -1) &&
          getComputedStyle(element).position !== 'fixed'
        );
      })
      .slice(0, 5)
      .map((element) => element.outerHTML.slice(0, 120)),
  );
  expect(wide).toEqual([]);
}

test('a new order opens as its own screen with one floating next step', async ({
  page,
}) => {
  await signIn(page, ['orders.read', 'orders.manage']);
  const order = {
    id: ORDER_ID,
    number: 'BEE-2026-001',
    status: 'new',
    createdAt: '2026-11-18T10:00:00.000Z',
    updatedAt: '2026-11-18T10:00:00.000Z',
    deliveryMethod: 'courier',
    warehouse: null,
    recipientName: 'Иван Иванов',
    phone: '+373600000001',
    locality: 'Кишинёв',
    address: 'ул. Пушкина, 1',
    postalCode: '2001',
    comment: null,
    itemsTotalMinor: 25000,
    discountMinor: 0,
    discountLabel: null,
    bonusMinor: 0,
    promoCode: null,
    promoMinor: 0,
    deliveryPriceMinor: null,
    totalMinor: null,
    currency: 'MDL',
    paymentMethod: 'on_delivery',
    trackingNumber: null,
    items: [
      {
        variantId: variant.id,
        productSlug: 'uley-dadan',
        sku: variant.sku,
        name: product.translations.ru.name,
        variantName: variant.name,
        unitPriceMinor: 25000,
        quantity: 1,
      },
    ],
    history: [{ status: 'new', at: '2026-11-18T10:00:00.000Z' }],
  };
  await page.route('**/api/v1/admin/orders*', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: ORDER_ID,
            number: order.number,
            status: 'new',
            createdAt: order.createdAt,
            deliveryMethod: 'courier',
            recipientName: order.recipientName,
            phone: order.phone,
            itemsTotalMinor: 25000,
            discountMinor: 0,
            deliveryPriceMinor: null,
            totalMinor: null,
            currency: 'MDL',
            quantity: 1,
          },
        ],
        total: 1,
        counts: {
          new: 1,
          confirmed: 0,
          ready: 0,
          shipped: 0,
          completed: 0,
          cancelled: 0,
        },
      },
    }),
  );
  await page.route(`**/api/v1/admin/orders/${ORDER_ID}`, (route) =>
    route.fulfill({ json: order }),
  );

  await page.goto('http://127.0.0.1:4173');
  await page.getByRole('button', { name: 'Заказы' }).click();
  await expectFitsPhone(page);
  await page.getByText(order.number).first().click();
  await expect(
    page.getByRole('button', { name: /Подтвердить/ }).first(),
  ).toBeVisible();
  await expect(page.getByRole('navigation')).toBeHidden();
  await expectFitsPhone(page);
});

test('the product editor keeps saving within reach on the phone', async ({
  page,
}) => {
  await signIn(page, ['products.read', 'products.write', 'media.write']);
  await page.route('**/api/v1/catalog/metadata*', (route) =>
    route.fulfill({ json: metadata }),
  );
  await page.route('**/api/v1/admin/products*', (route) =>
    route.fulfill({ json: { items: [product], total: 1, page: 1, limit: 8 } }),
  );
  await page.route(`**/api/v1/admin/products/${product.id}`, (route) =>
    route.fulfill({ json: product }),
  );

  await page.goto('http://127.0.0.1:4173');
  await expectFitsPhone(page);
  // На телефоне таблица скрыта, товар открывается карточкой.
  await page
    .getByText(product.translations.ru.name)
    .filter({ visible: true })
    .first()
    .click();
  await expect(
    page.getByRole('button', { name: /Сохранить/ }).first(),
  ).toBeVisible();
  await expectFitsPhone(page);
});

test('stock is corrected in a sheet from the bottom', async ({ page }) => {
  await signIn(page, ['inventory.read', 'inventory.adjust']);
  await page.route('**/api/v1/admin/inventory?*', (route) =>
    route.fulfill({
      json: {
        warehouses: [
          {
            id: warehouseId,
            code: 'KIV',
            name: 'Кишинёв',
            onHand: 3,
            reserved: 1,
            positions: 1,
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
                balances: [{ warehouseId, onHand: 3, reserved: 1 }],
              },
            ],
          },
        ],
      },
    }),
  );

  await page.goto('http://127.0.0.1:4173');
  await expectFitsPhone(page);
  await page.getByText(product.translations.ru.name).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectFitsPhone(page);
});

test('a category opens for editing on the phone', async ({ page }) => {
  await signIn(page, ['products.read', 'products.write']);
  await page.route('**/api/v1/admin/products*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, limit: 8 } }),
  );
  await page.route('**/api/v1/catalog/metadata*', (route) =>
    route.fulfill({ json: { categories: [], brands: [], attributes: [] } }),
  );
  await page.route('**/api/v1/admin/references', (route) =>
    route.fulfill({
      json: {
        categories: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            slug: 'ulei',
            nameRu: 'Ульи',
            nameRo: 'Stupi',
            products: 4,
          },
        ],
        brands: [],
        attributes: [],
      },
    }),
  );

  await page.goto('http://127.0.0.1:4173');
  await page.getByRole('button', { name: 'Справочники' }).click();
  await expectFitsPhone(page);
  await page.getByText('Ульи', { exact: true }).first().click();
  // Открытая категория — отдельный экран: назад к списку, меню внизу спрятано.
  await expect(page.getByRole('button', { name: /Сохранить/ })).toBeVisible();
  await expect(page.getByRole('navigation')).toBeHidden();
  await expectFitsPhone(page);
  await page.getByRole('button', { name: 'Ульи', exact: true }).click();
  await expect(page.getByRole('navigation')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Категории' })).toBeVisible();
});
