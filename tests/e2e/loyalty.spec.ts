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
