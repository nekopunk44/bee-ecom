import { expect, test } from '@playwright/test';

const hives = '11111111-1111-4111-8111-111111111111';
const tools = '22222222-2222-4222-8222-222222222222';

test('references are edited in place and only unused ones can be deleted', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        email: 'editor@example.test',
        permissions: ['products.read', 'products.write'],
      },
    }),
  );
  await page.route('**/api/v1/admin/products*', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, limit: 8 } }),
  );
  await page.route('**/api/v1/catalog/metadata*', (route) =>
    route.fulfill({ json: { categories: [], brands: [], attributes: [] } }),
  );
  let categories = [
    { id: hives, slug: 'ulei', nameRu: 'Ульи', nameRo: 'Stupi', products: 4 },
    {
      id: tools,
      slug: 'unelte',
      nameRu: 'Инструмент',
      nameRo: 'Unelte',
      products: 0,
    },
  ];
  await page.route('**/api/v1/admin/references', (route) =>
    route.fulfill({ json: { categories, brands: [], attributes: [] } }),
  );
  const writes: { method: string; url: string; body: unknown }[] = [];
  await page.route(/\/api\/v1\/admin\/(categories|attributes)/, (route) => {
    const request = route.request();
    writes.push({
      method: request.method(),
      url: request.url(),
      body: request.postDataJSON(),
    });
    if (request.method() === 'DELETE') {
      categories = categories.filter((c) => !request.url().endsWith(c.id));
      return route.fulfill({ json: { deleted: true } });
    }
    if (request.method() === 'PUT') {
      const body = request.postDataJSON();
      categories = categories.map((c) =>
        request.url().endsWith(c.id) ? { ...c, ...body } : c,
      );
      return route.fulfill({ json: { id: hives } });
    }
    return route.fulfill({ status: 201, json: { id: 'frame_size' } });
  });

  await page.goto('http://127.0.0.1:4173');
  await page.getByRole('button', { name: 'Справочники' }).click();

  // A used category: rename in place, deleting is explained, not offered
  await page.getByRole('button', { name: /Ульи/ }).click();
  await page.getByLabel('Название по-русски').fill('Ульи и корпуса');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByText('«Ульи и корпуса» сохранено.')).toBeVisible();
  expect(writes.at(-1)).toEqual({
    method: 'PUT',
    url: expect.stringContaining(`/api/v1/admin/categories/${hives}`),
    body: { slug: 'ulei', nameRu: 'Ульи и корпуса', nameRo: 'Stupi' },
  });
  await page.getByRole('button', { name: /Ульи и корпуса/ }).click();
  await expect(
    page.getByText(
      'Удалить можно, когда в категории не останется товаров. Сейчас их 4.',
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Удалить' })).toHaveCount(0);

  // An unused one can go
  await page.getByRole('button', { name: /Инструмент/ }).click();
  await page.getByRole('button', { name: 'Удалить' }).click();
  await expect(page.getByText('«Инструмент» удалено.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Инструмент/ })).toHaveCount(0);

  // The empty attributes tab explains what they are for and offers one button
  await page.getByRole('tab', { name: 'Характеристики' }).click();
  await expect(page.getByText('Характеристики пока нет')).toBeVisible();
  await page.getByRole('button', { name: 'Новая характеристика' }).click();
  await page.getByLabel('Код латиницей').fill('frame_size');
  await page.getByLabel('Название по-русски').fill('Размер рамки');
  await page.getByLabel('Название по-румынски').fill('Dimensiunea ramei');
  await page.getByLabel('Единица измерения').fill('мм');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await expect(page.getByText('«Размер рамки» добавлено.')).toBeVisible();
  expect(writes.at(-1)?.body).toEqual({
    code: 'frame_size',
    nameRu: 'Размер рамки',
    nameRo: 'Dimensiunea ramei',
    unit: 'мм',
  });
});
