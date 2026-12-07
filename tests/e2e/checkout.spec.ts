import { expect, test, type Page, type Route } from '@playwright/test';
import { product } from '../fixtures/catalog.mjs';

const variant = product.variants[0]!;
const orderId = '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const mainWarehouse = '0b7a4c1e-2f3d-4a5b-8c6d-7e8f9a0b1c2d';
const smallWarehouse = '1c8b5d2f-3a4e-4b6c-9d7e-8f9a0b1c2d3e';

const cartItem = {
  variantId: variant.id,
  productSlug: product.slug,
  sku: variant.sku,
  name: product.translations.ru.name,
  variantName: 'Стандарт',
  quantity: 2,
  unitPriceMinor: 125050,
  fullPriceMinor: 125050,
  sale: null,
  currency: 'MDL',
  available: 7,
};

const checkout = {
  cart: { items: [cartItem] },
  itemsTotalMinor: 250100,
  saleMinor: 0,
  level: {
    name: 'Новичок',
    discountPercent: 0,
    discountMinor: 0,
    spentMinor: 0,
    next: { name: 'Пасечник', discountPercent: 3, leftMinor: 500000 },
  },
  promo: null,
  bonus: { enabled: false, balance: 0, usable: 0, use: false, earnPercent: 3 },
  courierPriceMinor: 5000,
  warehouses: [
    { id: mainWarehouse, name: 'Кишинёв, Мунчештская 15', ready: true },
    { id: smallWarehouse, name: 'Бельцы, Индепенденцей 3', ready: false },
  ],
};

const failure = (route: Route, status: number, code: string) =>
  route.fulfill({
    status,
    json: { error: { code, message: code, requestId: 'test' } },
  });

/** Заказ, каким его вернёт API после оформления курьером. */
function placedOrder(status: 'new' | 'cancelled' = 'new') {
  const created = '2026-11-18T13:20:00Z';
  return {
    id: orderId,
    number: 'B-1001',
    status,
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
    itemsTotalMinor: 250100,
    discountMinor: 0,
    discountLabel: null,
    bonusMinor: 0,
    promoCode: null,
    promoMinor: 0,
    deliveryPriceMinor: 5000,
    totalMinor: 255100,
    currency: 'MDL',
    paymentMethod: 'on_delivery',
    trackingNumber: null,
    items: [
      {
        variantId: variant.id,
        productSlug: product.slug,
        sku: variant.sku,
        name: product.translations.ru.name,
        variantName: 'Стандарт',
        unitPriceMinor: 125050,
        quantity: 2,
      },
    ],
    history:
      status === 'new'
        ? [{ status: 'new', at: created }]
        : [
            { status: 'new', at: created },
            { status: 'cancelled', at: '2026-11-18T13:25:00Z' },
          ],
  };
}

async function checkoutPage(page: Page) {
  await page.route(
    (url) => url.pathname === '/api/v1/checkout',
    (route) => route.fulfill({ json: checkout }),
  );
  await page.goto('http://127.0.0.1:4321/ru/checkout/');
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
}

test('заказ курьером: ошибка телефона подсвечивает поле, после исправления заказ оформляется и отменяется', async ({
  page,
}) => {
  const requests: { key: string | null; body: Record<string, unknown> }[] = [];
  let cancelled = false;
  await page.route(
    (url) => url.pathname === '/api/v1/orders',
    async (route) => {
      requests.push({
        key: await route.request().headerValue('idempotency-key'),
        body: route.request().postDataJSON(),
      });
      if (requests.length === 1) return failure(route, 422, 'INVALID_PHONE');
      return route.fulfill({ status: 201, json: placedOrder() });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/v1/orders/${orderId}`,
    (route) =>
      route.fulfill({ json: placedOrder(cancelled ? 'cancelled' : 'new') }),
  );
  await page.route(
    (url) => url.pathname === `/api/v1/orders/${orderId}/cancel`,
    (route) => {
      cancelled = true;
      return route.fulfill({ json: placedOrder('cancelled') });
    },
  );
  await checkoutPage(page);

  await expect(page.getByText('50,00')).toBeVisible();
  await page.getByLabel('Адрес', { exact: true }).fill('ул. Пушкина 10, кв. 5');
  await page.getByLabel('Имя и фамилия').fill('Ион Попеску');
  await page.getByLabel('Телефон').fill('12345');
  await page.getByRole('button', { name: 'Подтвердить заказ' }).click();

  const phone = page.getByLabel('Телефон');
  await expect(phone).toHaveAttribute('aria-invalid', 'true');
  await expect(phone).toBeFocused();
  await expect(page.getByText('Укажите молдавский номер')).toBeVisible();

  await phone.fill('069 123 456');
  await page.getByRole('button', { name: 'Подтвердить заказ' }).click();
  await expect(page).toHaveURL(/\/ru\/orders\/[0-9a-f-]+\/\?placed=1$/);

  expect(requests).toHaveLength(2);
  expect(requests[1]!.body).toEqual({
    deliveryMethod: 'courier',
    recipientName: 'Ион Попеску',
    phone: '069 123 456',
    address: 'ул. Пушкина 10, кв. 5',
  });
  // Сервер отказал до создания заказа, поэтому повтор идёт с новым ключом.
  expect(requests[0]!.key).toMatch(/^[0-9a-f-]{36}$/);
  expect(requests[1]!.key).toMatch(/^[0-9a-f-]{36}$/);
  expect(requests[1]!.key).not.toBe(requests[0]!.key);

  await expect(page.getByRole('status')).toContainText('Заказ оформлен');
  await expect(
    page.getByRole('heading', { name: 'Заказ B-1001' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Отменить заказ' }).click();
  await page.getByRole('button', { name: 'Да, отменить' }).click();
  await expect(page.getByText('Отменён').first()).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Отменить заказ' }),
  ).toHaveCount(0);
});

test('самовывоз: склад без всех товаров выбрать нельзя, в заказ уходит готовый склад', async ({
  page,
}) => {
  let body: Record<string, unknown> | undefined;
  await page.route(
    (url) => url.pathname === '/api/v1/orders',
    (route) => {
      body = route.request().postDataJSON();
      return route.fulfill({ status: 201, json: placedOrder() });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/v1/orders/${orderId}`,
    (route) => route.fulfill({ json: placedOrder() }),
  );
  await checkoutPage(page);

  await page.getByLabel('Самовывоз со склада').check();
  const warehouse = page.getByLabel('Склад', { exact: true });
  await expect(warehouse).toHaveValue(mainWarehouse);
  await expect(
    warehouse.locator('option', { hasText: 'Бельцы' }),
  ).toBeDisabled();
  await expect(page.getByLabel('Адрес', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Бесплатно')).toBeVisible();

  await page.getByLabel('Имя и фамилия').fill('Ион Попеску');
  await page.getByLabel('Телефон').fill('+373 69 123 456');
  await page.getByRole('button', { name: 'Подтвердить заказ' }).click();
  await expect(page).toHaveURL(/placed=1$/);
  expect(body).toEqual({
    deliveryMethod: 'pickup',
    recipientName: 'Ион Попеску',
    phone: '+373 69 123 456',
    warehouseId: mainWarehouse,
  });
});

test('нехватка товара при оформлении обновляет данные и объясняет, что случилось', async ({
  page,
}) => {
  await page.route(
    (url) => url.pathname === '/api/v1/orders',
    (route) => failure(route, 409, 'INVENTORY_NOT_AVAILABLE'),
  );
  await checkoutPage(page);
  await page.unroute((url) => url.pathname === '/api/v1/checkout');
  await page.route(
    (url) => url.pathname === '/api/v1/checkout',
    (route) =>
      route.fulfill({
        json: {
          ...checkout,
          cart: { items: [{ ...cartItem, available: 1 }] },
        },
      }),
  );
  await page.getByLabel('Адрес', { exact: true }).fill('ул. Пушкина 10, кв. 5');
  await page.getByLabel('Имя и фамилия').fill('Ион Попеску');
  await page.getByLabel('Телефон').fill('069123456');
  await page.getByRole('button', { name: 'Подтвердить заказ' }).click();
  await expect(page.getByText('Наличие изменилось')).toBeVisible();
  await expect(page.getByText('Доступно только 1')).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Изменить корзину' }),
  ).toBeVisible();
});

test('список заказов ведёт к заказу; без входа страницы просят войти', async ({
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
              number: 'B-1001',
              status: 'new',
              createdAt: '2026-11-18T13:20:00Z',
              deliveryMethod: 'post',
              itemsTotalMinor: 250100,
              discountMinor: 0,
              deliveryPriceMinor: null,
              totalMinor: null,
              currency: 'MDL',
              quantity: 2,
            },
          ],
        },
      }),
  );
  await page.goto('http://127.0.0.1:4321/ru/orders/');
  const link = page.getByRole('link', { name: /Заказ B-1001/ });
  await expect(link).toContainText('Почтой');
  await expect(link).toContainText('+ доставка');
  await expect(link).toHaveAttribute('href', `/ru/orders/${orderId}/`);

  await page.route(
    (url) => url.pathname === '/api/v1/checkout',
    (route) => failure(route, 401, 'AUTH_REQUIRED'),
  );
  await page.goto('http://127.0.0.1:4321/ru/checkout/');
  await expect(
    page.getByText('Войдите в аккаунт, чтобы оформить заказ.'),
  ).toBeVisible();
});

test('акция: товары по старой цене, отдельная строка «Акции» и итог по новой', async ({
  page,
}) => {
  await page.route(
    (url) => url.pathname === '/api/v1/checkout',
    (route) =>
      route.fulfill({
        json: {
          ...checkout,
          cart: {
            items: [
              {
                ...cartItem,
                unitPriceMinor: 100040,
                sale: {
                  id: '77777777-7777-4777-8777-777777777777',
                  name: { ru: 'Подготовка к зимовке', ro: 'Iernare' },
                  percent: 20,
                  priceMinor: 100040,
                  showOldPrice: true,
                  endsOn: null,
                },
              },
            ],
          },
          itemsTotalMinor: 200080,
          saleMinor: 50020,
        },
      }),
  );
  await page.goto('http://127.0.0.1:4321/ru/checkout/');
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
  const summary = page.locator('dl').filter({ hasText: 'Итого' });
  await expect(summary.getByText(/2\s501,00/)).toBeVisible();
  await expect(summary.getByText('Акции')).toBeVisible();
  await expect(summary.getByText(/500,20/)).toBeVisible();
  // 2 000,80 по акции + 50,00 доставки курьером
  await expect(summary.getByText(/2\s050,80/)).toBeVisible();
});

test('скидка уровня видна в оформлении и уменьшает итог', async ({ page }) => {
  await page.route(
    (url) => url.pathname === '/api/v1/checkout',
    (route) =>
      route.fulfill({
        json: {
          ...checkout,
          level: {
            name: 'Пасечник',
            discountPercent: 3,
            discountMinor: 7503,
            spentMinor: 650000,
            next: { name: 'Мастер', discountPercent: 5, leftMinor: 850000 },
          },
        },
      }),
  );
  await page.goto('http://127.0.0.1:4321/ru/checkout/');
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
  const summary = page.locator('dl').filter({ hasText: 'Итого' });
  await expect(summary.getByText('Скидка уровня «Пасечник»')).toBeVisible();
  await expect(summary.getByText(/75,03/)).toBeVisible();
  // 2 501,00 − 75,03 + 50,00 доставки курьером
  await expect(summary.getByText(/2\s475,97/)).toBeVisible();
  await expect(
    page.getByText('до уровня «Мастер» со скидкой 5%', { exact: false }),
  ).toBeVisible();
});

test('баллы включаются переключателем и уменьшают итог', async ({ page }) => {
  let use = false;
  const withBonus = () => ({
    ...checkout,
    bonus: { enabled: true, balance: 150, usable: 150, use, earnPercent: 3 },
  });
  await page.route(
    (url) => url.pathname === '/api/v1/checkout',
    (route) => route.fulfill({ json: withBonus() }),
  );
  await page.route(
    (url) => url.pathname === '/api/v1/checkout/bonus',
    (route) => {
      use = route.request().postDataJSON().use;
      return route.fulfill({ json: withBonus() });
    },
  );
  await page.goto('http://127.0.0.1:4321/ru/checkout/');
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
  const toggle = page.getByRole('switch', { name: /Оплатить баллами 150 L/ });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  expect(use).toBe(true);
  const summary = page.locator('dl').filter({ hasText: 'Итого' });
  await expect(summary.getByText('Оплачено баллами')).toBeVisible();
  // 2 501,00 − 150,00 баллами + 50,00 доставки курьером
  await expect(summary.getByText(/2\s401,00/)).toBeVisible();
});

test('промокод применяется, объясняет условия и убирается', async ({
  page,
}) => {
  let promo: {
    code: string;
    discountMinor: number;
    failure: string | null;
  } | null = null;
  const sent: unknown[] = [];
  await page.route(
    (url) => url.pathname === '/api/v1/checkout',
    (route) => route.fulfill({ json: { ...checkout, promo } }),
  );
  await page.route(
    (url) => url.pathname === '/api/v1/checkout/promo',
    (route) => {
      const { code } = route.request().postDataJSON();
      const upper = code === null ? null : String(code).toUpperCase();
      sent.push(code);
      if (upper === 'NOPE') return failure(route, 404, 'PROMO_NOT_FOUND');
      promo =
        upper === null
          ? null
          : upper === 'BIG'
            ? { code: 'BIG', discountMinor: 0, failure: 'MIN_ORDER' }
            : { code: 'MED10', discountMinor: 25010, failure: null };
      return route.fulfill({ json: { ...checkout, promo } });
    },
  );
  await page.goto('http://127.0.0.1:4321/ru/checkout/');
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);

  const field = page.getByLabel('Промокод', { exact: true });
  await field.fill('NOPE');
  await page.getByRole('button', { name: 'Применить' }).click();
  await expect(page.getByText('Такого промокода нет')).toBeVisible();
  await expect(field).toHaveAttribute('aria-invalid', 'true');

  await field.fill('big');
  await page.getByRole('button', { name: 'Применить' }).click();
  await expect(
    page.getByText('Сумма заказа меньше, чем нужно для промокода.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Убрать' }).click();
  expect(sent.at(-1)).toBe(null);

  await page.getByLabel('Промокод', { exact: true }).fill('med10');
  await page.getByRole('button', { name: 'Применить' }).click();
  const summary = page.locator('dl').filter({ hasText: 'Итого' });
  await expect(summary.getByText('Промокод MED10')).toBeVisible();
  // 2 501,00 − 250,10 по коду + 50,00 доставки курьером
  await expect(summary.getByText(/2\s300,90/)).toBeVisible();
  expect(sent).toEqual(['NOPE', 'big', null, 'med10']);
});
