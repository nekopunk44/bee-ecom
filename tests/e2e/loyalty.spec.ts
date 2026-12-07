import { expect, test } from '@playwright/test';

const base = '11111111-1111-4111-8111-111111111111';
const master = '22222222-2222-4222-8222-222222222222';

test('levels are added, edited in place, and the first level stays at zero', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: { email: 'manager@example.test', permissions: ['loyalty.manage'] },
    }),
  );
  let loyalty = {
    period: 'all',
    levels: [
      {
        id: base,
        nameRu: 'Новичок',
        nameRo: 'Începător',
        thresholdMinor: 0,
        discountPercent: 0,
      },
    ],
  };
  const writes: { method: string; url: string; body: unknown }[] = [];
  await page.route(/\/api\/v1\/admin\/loyalty/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET') return route.fulfill({ json: loyalty });
    const body = request.postDataJSON();
    writes.push({ method: request.method(), url: url.pathname, body });
    if (url.pathname.endsWith('/period')) {
      loyalty = { ...loyalty, period: body.period };
      return route.fulfill({ json: loyalty });
    }
    if (request.method() === 'POST') {
      loyalty = {
        ...loyalty,
        levels: [...loyalty.levels, { id: master, ...body }],
      };
      return route.fulfill({ status: 201, json: { id: master } });
    }
    loyalty = {
      ...loyalty,
      levels: loyalty.levels.map((level) =>
        url.pathname.endsWith(level.id) ? { ...level, ...body } : level,
      ),
    };
    return route.fulfill({ json: { id: master } });
  });

  await page.goto('http://127.0.0.1:4173');
  await expect(page.getByRole('heading', { name: 'Лояльность' })).toBeVisible();

  // The first level: its threshold is fixed and it cannot be deleted
  await page.getByRole('button', { name: /Новичок/ }).click();
  await expect(page.getByLabel('Сумма покупок от')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Удалить' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Новый уровень' }).click();
  await page.getByLabel('Название по-русски').fill('Мастер');
  await page.getByLabel('Название по-румынски').fill('Maestru');
  await page.getByLabel('Сумма покупок от').fill('15 000');
  await page.getByRole('button', { name: 'Больше' }).click();
  await page.getByRole('button', { name: 'Больше' }).click();
  await page.getByRole('button', { name: 'Добавить уровень' }).click();
  await expect(page.getByText('Уровень «Мастер» добавлен.')).toBeVisible();
  expect(writes.at(-1)).toEqual({
    method: 'POST',
    url: '/api/v1/admin/loyalty/levels',
    body: {
      nameRu: 'Мастер',
      nameRo: 'Maestru',
      thresholdMinor: 1500000,
      discountPercent: 5,
    },
  });
  const row = page.getByRole('button', { name: /Мастер/ });
  await expect(row).toContainText('От 15 000 L покупок');
  await expect(row).toContainText('−5%');

  await page.getByRole('radio', { name: 'За 12 месяцев' }).click();
  await expect(
    page.getByText('Покупки считаются за последние 12 месяцев.'),
  ).toBeVisible();
  expect(writes.at(-1)?.body).toEqual({ period: 'year' });
});

test('bonus rules are saved and points are added by hand with a reason', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: { email: 'manager@example.test', permissions: ['loyalty.manage'] },
    }),
  );
  let settings = {
    enabled: false,
    earnPercent: 3,
    payPercent: 30,
    signupPoints: 100,
    expireMonths: 12,
    excludePaid: true,
  };
  const customer = {
    id: '33333333-3333-4333-8333-333333333333',
    email: 'ion@example.test',
    name: 'Ион Попеску',
    phone: '+37369111222',
    balance: 20,
  };
  const sent: unknown[] = [];
  await page.route(/\/api\/v1\/admin\/loyalty/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/bonus')) {
      if (request.method() === 'PUT') {
        settings = request.postDataJSON();
        sent.push(settings);
      }
      return route.fulfill({ json: settings });
    }
    if (url.pathname.endsWith('/customers'))
      return route.fulfill({
        json: url.searchParams.get('q') === '069111' ? [customer] : [],
      });
    if (url.pathname.endsWith('/points')) {
      const body = request.postDataJSON();
      sent.push(body);
      return route.fulfill({ json: { balance: 20 + body.points } });
    }
    return route.fulfill({ json: { period: 'all', levels: [] } });
  });

  await page.goto('http://127.0.0.1:4173');
  await page.getByRole('tab', { name: 'Бонусы' }).click();
  const on = page.getByRole('switch', { name: 'Выключены' });
  await on.click();
  await page.getByLabel('Оплатить баллами до').fill('25');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByText('Правила баллов сохранены.')).toBeVisible();
  expect(sent.at(-1)).toEqual({ ...settings, enabled: true, payPercent: 25 });

  await page.getByLabel('Покупатель').fill('069111');
  await page.getByRole('button', { name: 'Найти' }).click();
  await page.getByRole('button', { name: /Ион Попеску/ }).click();
  await expect(
    page.getByRole('button', { name: 'Начислить 50' }),
  ).toBeDisabled();
  await page
    .getByLabel('Причина, её увидит покупатель')
    .fill('Извините за задержку');
  await page.getByRole('button', { name: 'Начислить 50' }).click();
  await expect(
    page.getByText('Начислено 50 баллов. Теперь у покупателя 70.'),
  ).toBeVisible();
  expect(sent.at(-1)).toEqual({ points: 50, reason: 'Извините за задержку' });
  // Now 70 points: taking 50 is allowed, taking 80 is not
  await expect(page.getByRole('button', { name: 'Списать 50' })).toBeDisabled();
  await page.getByLabel('Причина, её увидит покупатель').fill('Ошибка');
  await expect(page.getByRole('button', { name: 'Списать 50' })).toBeEnabled();
  for (let i = 0; i < 3; i++)
    await page.getByRole('button', { name: 'Больше' }).click();
  await expect(page.getByRole('button', { name: 'Списать 80' })).toBeDisabled();
});

test('a promo code is added with conditions and a running one is stopped', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: { email: 'manager@example.test', permissions: ['loyalty.manage'] },
    }),
  );
  type Promo = Record<string, unknown> & { id: string; status: string };
  let promos: Promo[] = [];
  const sent: { method: string; path: string; body: unknown }[] = [];
  await page.route(/\/api\/v1\/admin\/loyalty/, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.includes('/promos'))
      return route.fulfill({ json: { period: 'all', levels: [] } });
    if (request.method() === 'GET') return route.fulfill({ json: promos });
    const body = request.postDataJSON();
    sent.push({ method: request.method(), path, body });
    if (path.endsWith('/stop')) {
      promos = promos.map((p) => ({ ...p, status: 'done' }));
      return route.fulfill({ json: promos[0] });
    }
    const saved = {
      id: '44444444-4444-4444-8444-444444444444',
      ...body,
      status: 'live',
      uses: 0,
    };
    promos = [saved];
    return route.fulfill({ status: 201, json: saved });
  });

  await page.goto('http://127.0.0.1:4173');
  await page.getByRole('tab', { name: 'Промокоды' }).click();
  await expect(
    page.getByText('Промокодов пока нет.', { exact: false }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Новый промокод' }).click();
  await page.getByLabel('Код', { exact: true }).fill('med10');
  await page.getByLabel('Заказ от').fill('500');
  await page.getByLabel('Раз на покупателя').fill('');
  await page.getByText('Вместе со скидкой уровня').click();
  await expect(
    page.getByText('Скидка уровня с этим кодом не действует.', {
      exact: false,
    }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Добавить промокод' }).click();
  await expect(page.getByText('Промокод MED10 добавлен.')).toBeVisible();
  expect(sent[0]).toMatchObject({
    method: 'POST',
    body: {
      code: 'MED10',
      kind: 'percent',
      value: 10,
      minOrderMinor: 50000,
      perCustomer: null,
      firstOrderOnly: false,
      withLevel: false,
      endsOn: null,
    },
  });
  const row = page.getByRole('button', { name: /MED10/ });
  await expect(row).toContainText('−10% на заказ от 500 L');
  await expect(row).toContainText('Действует');

  await row.click();
  await page.getByRole('button', { name: 'Остановить' }).click();
  await expect(page.getByText('Промокод MED10 остановлен.')).toBeVisible();
  await expect(page.getByRole('button', { name: /MED10/ })).toContainText(
    'Закончился',
  );
});

test('a sale covers a category for a period and the shop rules are set once', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: { email: 'manager@example.test', permissions: ['loyalty.manage'] },
    }),
  );
  await page.route('**/api/v1/catalog/metadata*', (route) =>
    route.fulfill({
      json: {
        categories: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            slug: 'feeding',
            name: 'Уход и подкормка',
          },
        ],
        brands: [],
        attributes: [],
      },
    }),
  );
  type Sale = Record<string, unknown> & { id: string; status: string };
  let sales: Sale[] = [];
  let rules = { saleWithLevel: 'max', promoOnSale: false, bonusOnSale: true };
  const sent: { method: string; path: string; body: unknown }[] = [];
  await page.route(/\/api\/v1\/admin\/loyalty/, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/sale-rules')) {
      rules = request.postDataJSON();
      sent.push({ method: 'PUT', path, body: rules });
      return route.fulfill({ json: rules });
    }
    if (!path.includes('/sales'))
      return route.fulfill({ json: { period: 'all', levels: [] } });
    if (request.method() === 'GET')
      return route.fulfill({ json: { sales, rules } });
    const body = request.postDataJSON();
    sent.push({ method: request.method(), path, body });
    const saved = {
      id: '55555555-5555-4555-8555-555555555555',
      ...body,
      targets: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          name: 'Уход и подкормка',
        },
      ],
      status: 'live',
      products: 3,
      sold: 0,
    };
    sales = [saved];
    return route.fulfill({ status: 201, json: saved });
  });

  await page.goto('http://127.0.0.1:4173');
  await page.getByRole('tab', { name: 'Акции' }).click();
  await expect(
    page.getByText('Акций пока нет.', { exact: false }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Новая акция' }).click();
  await page.getByLabel('Название по-русски').fill('Подготовка к зимовке');
  await page.getByLabel('По-румынски').fill('Pregătire de iernare');
  await page.getByRole('button', { name: 'Уход и подкормка' }).click();
  await page.getByRole('textbox', { name: /Скидка/ }).fill('15');
  await page.getByRole('button', { name: 'Добавить акцию' }).click();
  await expect(
    page.getByText('Акция «Подготовка к зимовке» добавлена.'),
  ).toBeVisible();
  expect(sent[0]).toMatchObject({
    method: 'POST',
    body: {
      nameRu: 'Подготовка к зимовке',
      nameRo: 'Pregătire de iernare',
      discountPercent: 15,
      scope: 'category',
      targets: ['11111111-1111-4111-8111-111111111111'],
      endsOn: null,
      showOldPrice: true,
    },
  });
  const row = page.getByRole('button', { name: /Подготовка к зимовке/ });
  await expect(row).toContainText('−15%');
  await expect(row).toContainText('Категория «Уход и подкормка»');
  await expect(row).toContainText('Идёт');

  await page.getByRole('radio', { name: 'Обе сразу' }).click();
  await expect(page.getByRole('radio', { name: 'Обе сразу' })).toBeChecked();
  expect(sent.at(-1)).toMatchObject({
    path: '/api/v1/admin/loyalty/sale-rules',
    body: { saleWithLevel: 'both', promoOnSale: false, bonusOnSale: true },
  });
});
