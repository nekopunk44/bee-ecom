import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
let staff, category, brand, hive, feeder, hiveProduct;
const courier = {
  deliveryMethod: 'courier',
  recipientName: 'Sale Customer',
  phone: '069 777 222',
  address: 'str. Test 2, ap. 2',
};
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

before(async () => {
  const directory = new URL('../database/migrations/', import.meta.url);
  for (const name of (await readdir(directory))
    .filter((f) => f.endsWith('.sql'))
    .sort())
    await db.exec(await readFile(new URL(name, directory), 'utf8'));
  staff = (
    await one(
      "INSERT INTO users(email,password_hash) VALUES('sale-staff@example.test','x') RETURNING id",
    )
  ).id;
  category = (
    await one("INSERT INTO categories(slug) VALUES('feeding') RETURNING id")
  ).id;
  await db.query(
    "INSERT INTO category_translations(category_id,locale,name) VALUES($1,'ru','Подкормка'),($1,'ro','Hrănire')",
    [category],
  );
  brand = (
    await one(
      "INSERT INTO brands(slug,name) VALUES('inox','Inox Prisaca') RETURNING id",
    )
  ).id;
  const product = async (slug, price, extra = {}) => {
    const id = (
      await one(
        "INSERT INTO products(slug,status,brand_id) VALUES($1,'active',$2) RETURNING id",
        [slug, extra.brand ?? null],
      )
    ).id;
    await db.query(
      "INSERT INTO product_translations(product_id,locale,name) VALUES($1,'ru',$2),($1,'ro',$2)",
      [id, slug],
    );
    if (extra.category)
      await db.query(
        'INSERT INTO product_categories(product_id,category_id) VALUES($1,$2)',
        [id, extra.category],
      );
    const variant = (
      await one(
        "INSERT INTO product_variants(product_id,sku,name,price_minor) VALUES($1,$2,'One',$3) RETURNING id",
        [id, slug.toUpperCase(), price],
      )
    ).id;
    return { id, variant };
  };
  ({ id: hiveProduct, variant: hive } = await product('sale-hive', 100000));
  ({ variant: feeder } = await product('sale-feeder', 20000, {
    category,
    brand,
  }));
  const warehouse = (
    await one(
      "INSERT INTO warehouses(code,name) VALUES('sale-main','Main') RETURNING id",
    )
  ).id;
  await db.query(
    'INSERT INTO inventory_balances(warehouse_id,variant_id,on_hand) VALUES($1,$2,100),($1,$3,100)',
    [warehouse, hive, feeder],
  );
  await db.query(
    'UPDATE loyalty_levels SET discount_percent = 5 WHERE threshold_minor = 0',
  );
});
after(() => db.close());

const customer = async (email) =>
  (
    await one(
      'INSERT INTO users(email,password_hash) VALUES($1,$2) RETURNING id',
      [email, 'x'],
    )
  ).id;
const sale = (fields) =>
  one('SELECT admin_sale_save(NULL,$1::jsonb,$2,$3) AS r', [
    JSON.stringify({
      nameRu: 'Подготовка к зимовке',
      nameRo: 'Pregătire de iernare',
      discountPercent: 15,
      scope: 'category',
      targets: [category],
      startsOn: '2026-01-01',
      endsOn: null,
      showOldPrice: true,
      ...fields,
    }),
    staff,
    randomUUID(),
  ]).then((row) => row.r);
const stop = (id) =>
  one('SELECT admin_sale_stop($1,$2,$3) AS r', [id, staff, randomUUID()]);
const rules = (body) =>
  one('SELECT admin_sale_rules_save($1::jsonb,$2,$3) AS r', [
    JSON.stringify(body),
    staff,
    randomUUID(),
  ]).then((row) => row.r);
const put = (id, variant, quantity = 1) =>
  db.query("SELECT customer_cart_set_item($1,$2,$3,'ru')", [
    id,
    variant,
    quantity,
  ]);
const checkout = (id) =>
  one("SELECT checkout_document($1,'ru') AS r", [id]).then((row) => row.r);
const place = async (id) => {
  const { r } = await one("SELECT order_place($1,$2,$3::jsonb,'ru') AS r", [
    id,
    randomUUID(),
    JSON.stringify(courier),
  ]);
  assert.equal(r.failure, undefined, JSON.stringify(r));
  return r;
};

test('a category sale lowers the price in the catalog, the cart and the order', async () => {
  const saved = await sale({});
  assert.equal(saved.status, 'live');
  assert.equal(saved.products, 1);
  assert.deepEqual(saved.targets, [{ id: category, name: 'Подкормка' }]);

  const product = (
    await one(
      "SELECT catalog_document(id) AS r FROM products WHERE slug='sale-feeder'",
    )
  ).r;
  assert.equal(product.variants[0].priceMinor, 20000, 'the base price stays');
  assert.equal(product.variants[0].sale.priceMinor, 17000);
  assert.equal(product.variants[0].sale.name.ro, 'Pregătire de iernare');

  const id = await customer('sale-one@example.test');
  await put(id, feeder, 2);
  const doc = await checkout(id);
  assert.equal(doc.cart.items[0].unitPriceMinor, 17000);
  assert.equal(doc.cart.items[0].fullPriceMinor, 20000);
  assert.equal(doc.itemsTotalMinor, 34000);
  assert.equal(doc.saleMinor, 6000);
  // The level (5%) is smaller than the sale (15%): on sale goods it gives way
  assert.equal(doc.level.discountMinor, 0);

  const order = await place(id);
  assert.equal(order.itemsTotalMinor, 34000);
  assert.equal(order.items[0].unitPriceMinor, 17000);
  const line = await one(
    'SELECT full_price_minor, sale_id FROM order_items WHERE variant_id = $1',
    [feeder],
  );
  assert.equal(Number(line.full_price_minor), 20000);
  assert.equal(line.sale_id, saved.id);
  await stop(saved.id);
});

test('the level adds what a small sale falls short of, or adds on top by the rule', async () => {
  const small = await sale({ discountPercent: 3 });
  const id = await customer('sale-two@example.test');
  await put(id, feeder);
  await put(id, hive);
  // hive: 5% of 1000 L; feeder: 200 L less 3%, the level adds 2% of 200 L
  assert.equal((await checkout(id)).level.discountMinor, 5000 + 400);

  await rules({ saleWithLevel: 'both' });
  // feeder at 194 L, plus 5% of it on top
  assert.equal((await checkout(id)).level.discountMinor, 5000 + 970);
  await rules({ saleWithLevel: 'max' });
  await stop(small.id);
});

test('a promo code skips sale goods unless the shop lets it cover them', async () => {
  const running = await sale({});
  await one('SELECT admin_promo_save(NULL,$1::jsonb,$2,$3) AS r', [
    JSON.stringify({
      code: 'SALE10',
      kind: 'percent',
      value: 10,
      minOrderMinor: 0,
      perCustomer: null,
      firstOrderOnly: false,
      withLevel: true,
      startsOn: '2026-01-01',
      endsOn: null,
    }),
    staff,
    randomUUID(),
  ]);
  const id = await customer('sale-three@example.test');
  await put(id, feeder);
  await one('SELECT checkout_use_promo($1,$2) AS r', [id, 'SALE10']);
  assert.equal((await checkout(id)).promo.failure, 'SALE_ONLY');

  await put(id, hive);
  // Only the hive counts: 1000 L less the 5% level, then 10%
  assert.equal((await checkout(id)).promo.discountMinor, 9500);

  await rules({ promoOnSale: true });
  // The whole cart: 1000 + 170 L less the 5% level on the hive, then 10%
  assert.equal((await checkout(id)).promo.discountMinor, 11200);
  await rules({ promoOnSale: false });
  await stop(running.id);
});

test('sales by brand and by product, the largest one wins', async () => {
  const byBrand = await sale({
    scope: 'brand',
    targets: [brand],
    discountPercent: 10,
  });
  const byProduct = await sale({
    scope: 'products',
    targets: [hiveProduct],
    discountPercent: 20,
  });
  const bigger = await sale({ discountPercent: 25 });
  const price = (variant) =>
    one('SELECT variant_unit_price($1) AS r', [variant]).then((row) =>
      Number(row.r),
    );
  assert.equal(await price(feeder), 15000, 'the 25% category sale beats 10%');
  assert.equal(await price(hive), 80000);
  for (const s of [byBrand, byProduct, bigger]) await stop(s.id);
  assert.equal(await price(feeder), 20000, 'stopped sales take nothing');
});

test('admin checks targets, dates and keeps sales that orders used', async () => {
  assert.deepEqual(await sale({ targets: [] }), { failure: 'NO_TARGETS' });
  assert.deepEqual(
    await sale({ startsOn: '2026-05-01', endsOn: '2026-04-01' }),
    { failure: 'CONFLICT' },
  );
  assert.deepEqual(await sale({ targets: [randomUUID()] }), {
    failure: 'CONFLICT',
  });
  const later = await sale({ startsOn: '2999-01-01' });
  assert.equal(later.status, 'soon');
  const removed = await one('SELECT admin_sale_delete($1,$2,$3) AS r', [
    later.id,
    staff,
    randomUUID(),
  ]);
  assert.deepEqual(removed.r, { deleted: true });

  const used = (
    await one(
      "SELECT id FROM loyalty_sales WHERE name_ru = 'Подготовка к зимовке' AND discount_percent = 15 ORDER BY created_at LIMIT 1",
    )
  ).id;
  const kept = await one('SELECT admin_sale_delete($1,$2,$3) AS r', [
    used,
    staff,
    randomUUID(),
  ]);
  assert.deepEqual(kept.r, { failure: 'IN_USE' });

  const doc = (await one('SELECT admin_sales_document() AS r')).r;
  assert.deepEqual(doc.rules, {
    saleWithLevel: 'max',
    promoOnSale: false,
    bonusOnSale: true,
  });
  assert.ok(doc.sales.every((s) => s.status === 'done'));
});
