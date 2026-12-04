import { expect, test } from '@playwright/test';
import { product } from '../fixtures/catalog.mjs';

const configurator = 'http://127.0.0.1:4321/ru/configurator/';

test('the configurator explains every line and what stayed out', async ({
  page,
}) => {
  await page.goto(configurator);
  // Без отправки формы набора нет, только поля со значениями по умолчанию.
  await expect(page.locator('.summary')).toHaveCount(0);
  await page.getByLabel('Бюджет, лей').fill('5000');
  await page.getByLabel('Сколько семей').fill('2');
  await page.getByText('Дымарь', { exact: true }).click();
  await page.getByRole('button', { name: 'Подобрать' }).click();
  await expect(page).toHaveURL(/budget=5000/);
  await expect(page).toHaveURL(/owned=smoker/);

  await expect(page.locator('.for')).toHaveText('Набор на 2 семьи, Дадан');
  await expect(page.locator('.state.ok')).toContainText(
    'Всё обязательное укладывается в бюджет.',
  );
  const hive = page.locator('.line[data-slot="hive"]');
  await expect(hive).toContainText(product.translations.ru.name);
  await expect(hive.locator('.why')).toHaveText(
    'Один улей или корпус на каждую семью. 2 семьи: 2 штуки.',
  );
  await expect(page.locator('.line[data-slot="frame"] .why')).toHaveText(
    'Полный комплект рамок на каждый улей. 12 рамок на улей × 2 семьи = 24 штуки, 3 упаковки по 10.',
  );
  await expect(
    page.getByRole('heading', { name: 'Если хватит бюджета' }),
  ).toBeVisible();
  const skipped = page.locator('.skipped');
  await expect(skipped.locator('[data-slot="smoker"]')).toContainText(
    'уже есть',
  );
  await expect(skipped.locator('[data-slot="super"]')).toContainText(
    'нет подходящего товара в наличии',
  );
  // Отмеченное остаётся отмеченным, форму можно поправить и отправить снова.
  await expect(page.getByRole('checkbox', { name: 'Дымарь' })).toBeChecked();
});

test('a short budget offers fewer colonies', async ({ page }) => {
  await page.goto(`${configurator}?budget=2500&hive=dadant&colonies=2`);
  await expect(page.locator('.state.short').first()).toContainText(
    'На обязательное не хватает',
  );
  await expect(page.locator('.skipped [data-slot="gloves"]')).toContainText(
    'не хватило бюджета',
  );
  await page.getByRole('link', { name: 'Пересчитать' }).click();
  await expect(page).toHaveURL(/colonies=1/);
  await expect(page.locator('.for')).toHaveText('Набор на 1 семью, Дадан');
  await expect(page.locator('.state.ok')).toBeVisible();
});

test('the whole kit goes to the cart in one tap', async ({ page }) => {
  const posted: unknown[] = [];
  await page.route(
    (url) => url.pathname === '/api/v1/cart',
    (route) =>
      route.fulfill({
        json: {
          items: [{ variantId: product.variants[0]!.id, quantity: 1 }],
        },
      }),
  );
  await page.route(
    (url) => url.pathname === '/api/v1/cart/items',
    async (route) => {
      posted.push(route.request().postDataJSON());
      await route.fulfill({ json: { items: [] } });
    },
  );
  await page.goto(`${configurator}?budget=5000&hive=dadant&colonies=2`);
  await page
    .getByRole('button', { name: 'Положить весь набор в корзину' })
    .click();
  await expect(page.locator('.kit-action [role="status"]')).toHaveText(
    'Набор в корзине',
  );
  await expect(
    page.getByRole('link', { name: 'Открыть корзину' }),
  ).toBeVisible();
  // К улью, который уже лежал в корзине, прибавились две штуки.
  expect(posted).toEqual([
    { variantId: product.variants[0]!.id, quantity: 3 },
    { variantId: '99999999-9999-4999-8999-999999999991', quantity: 3 },
    { variantId: '99999999-9999-4999-8999-999999999992', quantity: 1 },
    { variantId: '99999999-9999-4999-8999-999999999993', quantity: 1 },
  ]);
});

test('the configurator fits a phone and speaks Romanian', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto(
    'http://127.0.0.1:4321/ro/configurator/?budget=5000&hive=dadant&colonies=2',
  );
  await expect(page.locator('.for')).toHaveText('Set pentru 2 familii, Dadant');
  const width = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth,
    view: window.innerWidth,
  }));
  expect(width.page).toBeLessThanOrEqual(width.view);
  const line = page.locator('.line[data-slot="frame"]');
  const box = await line.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
});
