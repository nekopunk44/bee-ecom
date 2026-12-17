import { expect, test, type Page } from '@playwright/test';
import { product } from '../fixtures/catalog.mjs';

/*
 * Онлайн-оплата на витрине: выбор при оформлении, тестовая страница банка
 * (отказ, повтор, оплата) и статус оплаты в заказе и в списке заказов.
 */
const variant = product.variants[0]!;
const orderId = '7a2d3c4b-5e6f-4a70-9b8c-0d1e2f3a4b5c';
const created = '2026-12-02T10:15:00Z';
const expires = '2026-12-02T10:45:00Z';

const checkout = (onlinePayment: boolean) => ({
  cart: {
    items: [
      {
        variantId: variant.id,
        productSlug: product.slug,
        sku: variant.sku,
        name: product.translations.ru.name,
        variantName: 'Стандарт',
        quantity: 1,
        unitPriceMinor: 125050,
        fullPriceMinor: 125050,
        sale: null,
        currency: 'MDL',
        available: 7,
      },
    ],
  },
  itemsTotalMinor: 125050,
  saleMinor: 0,
  level: {
    name: 'Новичок',
    discountPercent: 0,
    discountMinor: 0,
    spentMinor: 0,
    next: null,
  },
  promo: null,
  bonus: { enabled: false, balance: 0, usable: 0, use: false, earnPercent: 3 },
  courierPriceMinor: 5000,
  onlinePayment,
  warehouses: [],
});

type PaymentStatus = 'pending' | 'paid' | 'failed';

function order(payment: PaymentStatus, attempts = 1) {
  return {
    id: orderId,
    number: 'B-1002',
    status: 'new',
    createdAt: created,
    updatedAt: created,
    deliveryMethod: 'courier',
    warehouse: null,
    recipientName: 'Ион Попеску',
    phone: '+37369123456',
    locality: null,
    address: 'ул. Пушкина 10, кв. 5',
    postalCode: null,
    comment: null,
    itemsTotalMinor: 125050,
    discountMinor: 0,
    discountLabel: null,
    bonusMinor: 0,
    promoCode: null,
    promoMinor: 0,
    deliveryPriceMinor: 5000,
    totalMinor: 130050,
    currency: 'MDL',
    paymentMethod: 'online',
    payment: {
      id: '8b3e4d5c-6f70-4b81-8c9d-1e2f3a4b5c6d',
      provider: 'test',
      status: payment,
      amountMinor: 130050,
      currency: 'MDL',
      coversDelivery: true,
      attempts,
      expiresAt: expires,
      paidAt: payment === 'paid' ? '2026-12-02T10:17:00Z' : null,
      refundedAt: null,
    },
    trackingNumber: null,
    items: [
      {
        variantId: variant.id,
        productSlug: product.slug,
        sku: variant.sku,
        name: product.translations.ru.name,
        variantName: 'Стандарт',
        unitPriceMinor: 125050,
        quantity: 1,
      },
    ],
    history: [{ status: 'new', at: created }],
  };
}

async function openCheckout(page: Page, onlinePayment: boolean) {
  await page.route(
    (url) => url.pathname === '/api/v1/checkout',
    (route) => route.fulfill({ json: checkout(onlinePayment) }),
  );
  await page.goto('http://127.0.0.1:4321/ru/checkout/');
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
}

test('онлайн-оплата: после оформления открывается банк, отказ можно повторить, оплаченный заказ это показывает', async ({
  page,
}) => {
  let state: PaymentStatus = 'pending';
  let attempts = 1;
  const decisions: unknown[] = [];
  let placedBody: Record<string, unknown> | undefined;
  await page.route(
    (url) => url.pathname === '/api/v1/orders',
    (route) => {
      if (route.request().method() === 'POST') {
        placedBody = route.request().postDataJSON();
        return route.fulfill({ status: 201, json: order(state) });
      }
      return route.fulfill({
        json: {
          items: [
            {
              id: orderId,
              number: 'B-1002',
              status: 'new',
              paymentStatus: state,
              createdAt: created,
              deliveryMethod: 'courier',
              itemsTotalMinor: 125050,
              discountMinor: 0,
              deliveryPriceMinor: 5000,
              totalMinor: 130050,
              currency: 'MDL',
              quantity: 1,
            },
          ],
        },
      });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/v1/orders/${orderId}`,
    (route) => route.fulfill({ json: order(state, attempts) }),
  );
  await page.route(
    (url) => url.pathname === `/api/v1/orders/${orderId}/payment/test`,
    (route) => {
      const body = route.request().postDataJSON() as { outcome: PaymentStatus };
      decisions.push(body);
      state = body.outcome;
      return route.fulfill({ json: order(state, attempts) });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/v1/orders/${orderId}/payment/retry`,
    (route) => {
      state = 'pending';
      attempts += 1;
      return route.fulfill({ json: order(state, attempts) });
    },
  );
  await openCheckout(page, true);

  // Пока выбрана оплата при получении, кнопка оформляет заказ как раньше.
  await expect(page.getByLabel(/При получении/)).toBeChecked();
  await expect(page.getByText('Онлайн-оплату пока не принимаем')).toHaveCount(
    0,
  );
  await page.getByLabel(/Картой онлайн/).check();
  await page.getByLabel('Адрес', { exact: true }).fill('ул. Пушкина 10, кв. 5');
  await page.getByLabel('Имя и фамилия').fill('Ион Попеску');
  await page.getByLabel('Телефон').fill('069 123 456');
  await page.getByRole('button', { name: 'Перейти к оплате' }).click();

  await expect(page).toHaveURL(/\/ru\/orders\/[0-9a-f-]+\/pay\/$/);
  expect(placedBody).toMatchObject({ paymentMethod: 'online' });
  await expect(
    page.getByRole('heading', { name: 'Заказ B-1002' }),
  ).toBeVisible();
  await expect(page.getByText('Тестовая оплата')).toBeVisible();

  // Отказ банка: заказ ждёт, можно попробовать ещё раз.
  await page.getByRole('button', { name: 'Отказаться' }).click();
  await expect(page.getByRole('status')).toContainText('Оплата не прошла');
  await page.getByRole('button', { name: 'Попробовать ещё раз' }).click();
  await page.getByRole('button', { name: /^Оплатить/ }).click();
  await expect(page.getByRole('status')).toContainText('Заказ оплачен');
  expect(decisions).toEqual([{ outcome: 'failed' }, { outcome: 'paid' }]);
  expect(attempts).toBe(2);

  // В заказе видно, что он оплачен; кнопки оплаты больше нет.
  await page.getByRole('link', { name: 'К заказу' }).click();
  await expect(page.getByText('Оплачено онлайн.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Оплатить' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Отменить заказ' }).click();
  await expect(
    page.getByText('Оплаченные деньги вернутся на карту.'),
  ).toBeVisible();

  await page.goto('http://127.0.0.1:4321/ru/orders/');
  await expect(page.getByText('Оплачен онлайн')).toBeVisible();
  await expect(page.getByText('Ждёт оплаты')).toHaveCount(0);
});

test('неоплаченный заказ в списке ждёт оплаты, а из заказа можно вернуться к банку', async ({
  page,
}) => {
  await page.route(
    (url) => url.pathname === '/api/v1/orders',
    (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: orderId,
              number: 'B-1002',
              status: 'new',
              paymentStatus: 'failed',
              createdAt: created,
              deliveryMethod: 'courier',
              itemsTotalMinor: 125050,
              discountMinor: 0,
              deliveryPriceMinor: 5000,
              totalMinor: 130050,
              currency: 'MDL',
              quantity: 1,
            },
          ],
        },
      }),
  );
  await page.route(
    (url) => url.pathname === `/api/v1/orders/${orderId}`,
    (route) => route.fulfill({ json: order('failed') }),
  );
  await page.goto('http://127.0.0.1:4321/ru/orders/');
  await expect(page.getByText('Ждёт оплаты')).toBeVisible();
  // Дата, способ и количество идут отдельными словами, без «·».
  await expect(page.locator('.meta').first()).not.toContainText('·');

  await page.getByRole('link', { name: /B-1002/ }).click();
  await expect(page.getByText('Онлайн-оплата не прошла.')).toBeVisible();
  await page.getByRole('link', { name: 'Оплатить' }).click();
  await expect(page).toHaveURL(/\/pay\/$/);
  await expect(
    page.getByRole('button', { name: 'Попробовать ещё раз' }),
  ).toBeVisible();
});

test('без онлайн-оплаты оформление предлагает только оплату при получении', async ({
  page,
}) => {
  await openCheckout(page, false);
  await expect(page.getByLabel(/Картой онлайн/)).toHaveCount(0);
  await expect(page.getByText('Онлайн-оплату пока не принимаем')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Подтвердить заказ' }),
  ).toBeVisible();
});
