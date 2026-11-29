import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
let customer, staff, variant, warehouse;
const courier = {
  deliveryMethod: 'courier',
  recipientName: 'Loyal Customer',
  phone: '069 123 456',
  address: 'str. Test 1, ap. 1',
};

const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

before(async () => {
  const directory = new URL('../database/migrations/', import.meta.url);
  for (const name of (await readdir(directory))
    .filter((f) => f.endsWith('.sql'))
    .sort())
    await db.exec(await readFile(new URL(name, directory), 'utf8'));
  customer = (
    await one(
      "INSERT INTO users(email,password_hash) VALUES('loyal@example.test','x') RETURNING id",
    )
  ).id;
  staff = (
    await one(
      "INSERT INTO users(email,password_hash) VALUES('loyal-staff@example.test','x') RETURNING id",
    )
  ).id;
  const product = (
    await one(
      "INSERT INTO products(slug,status) VALUES('loyal-hive','active') RETURNING id",
    )
  ).id;
  await db.query(
    "INSERT INTO product_translations(product_id,locale,name) VALUES($1,'ru','Улей'),($1,'ro','Stup')",
    [product],
  );
  variant = (
    await one(
      "INSERT INTO product_variants(product_id,sku,name,price_minor) VALUES($1,'LOYAL-1','Hive',300000) RETURNING id",
      [product],
    )
  ).id;
  warehouse = (
    await one(
      "INSERT INTO warehouses(code,name) VALUES('loyal-main','Main') RETURNING id",
    )
  ).id;
  await db.query(
    'INSERT INTO inventory_balances(warehouse_id,variant_id,on_hand) VALUES($1,$2,100)',
    [warehouse, variant],
  );
});
after(() => db.close());

const place = async (language = 'ru') => {
  await db.query('SELECT customer_cart_set_item($1,$2,1,$3)', [
    customer,
    variant,
    language,
  ]);
  const { r } = await one('SELECT order_place($1,$2,$3::jsonb,$4) AS r', [
    customer,
    randomUUID(),
    JSON.stringify(courier),
    language,
  ]);
  assert.equal(r.failure, undefined, JSON.stringify(r));
  return r;
};
const move = (orderId, from, to, fields = {}) =>
  db.query('SELECT order_transition($1,$2,$3,$4::jsonb)', [
    staff,
    orderId,
    randomUUID(),
    JSON.stringify({ from, to, ...fields }),
  ]);
const complete = async (order) => {
  await move(order.id, 'new', 'confirmed', { deliveryPriceMinor: 5000 });
  await move(order.id, 'confirmed', 'ready');
  await move(order.id, 'ready', 'shipped');
  await move(order.id, 'shipped', 'completed');
};
const save = (key, body) =>
  one('SELECT admin_loyalty_level_save($1,$2::jsonb,$3,$4) AS r', [
    key,
    JSON.stringify(body),
    staff,
    randomUUID(),
  ]).then((row) => row.r);

test('levels are managed and the base level stays at zero', async () => {
  const { r: start } = await one('SELECT admin_loyalty_document() AS r');
  assert.equal(start.period, 'all');
  assert.equal(start.levels.length, 1);
  const base = start.levels[0];
  assert.equal(base.thresholdMinor, 0);

  const master = await save(null, {
    nameRu: 'Мастер',
    nameRo: 'Maestru',
    thresholdMinor: 500000,
    discountPercent: 5,
  });
  assert.ok(master.id);
  assert.deepEqual(
    await save(null, {
      nameRu: 'Дубль',
      nameRo: 'Dublu',
      thresholdMinor: 500000,
      discountPercent: 6,
    }),
    { failure: 'CONFLICT' },
  );
  assert.deepEqual(await save(base.id, { ...base, thresholdMinor: 100 }), {
    failure: 'BASE_LEVEL',
  });
  assert.deepEqual(
    (
      await one('SELECT admin_loyalty_level_delete($1,$2,$3) AS r', [
        base.id,
        staff,
        randomUUID(),
      ])
    ).r,
    { failure: 'BASE_LEVEL' },
  );
});

test('the level discount is fixed on the order once enough is bought', async () => {
  // Nothing bought yet: the base level, no discount
  const first = await place();
  assert.equal(first.discountMinor, 0);
  assert.equal(first.discountLabel, null);
  await complete(first);

  // 3 000 L received is below the 5 000 L threshold
  const { r: checkout } = await one("SELECT checkout_document($1,'ru') AS r", [
    customer,
  ]);
  assert.equal(checkout.level.spentMinor, 300000);
  assert.deepEqual(checkout.level.next, {
    name: 'Мастер',
    discountPercent: 5,
    leftMinor: 200000,
  });
  const second = await place();
  assert.equal(second.discountMinor, 0);
  await complete(second);

  // 6 000 L received: «Мастер», 5% off the next order, in the order language
  await db.query('SELECT customer_cart_set_item($1,$2,1,$3)', [
    customer,
    variant,
    'ro',
  ]);
  const { r: now } = await one("SELECT checkout_document($1,'ro') AS r", [
    customer,
  ]);
  assert.equal(now.level.name, 'Maestru');
  assert.equal(now.level.discountMinor, 15000);
  assert.equal(now.level.next, null);
  const third = await place('ro');
  assert.equal(third.discountMinor, 15000);
  assert.equal(third.discountLabel, 'Maestru');
  await move(third.id, 'new', 'confirmed', { deliveryPriceMinor: 5000 });
  const { r: doc } = await one('SELECT order_document($1) AS r', [third.id]);
  assert.equal(doc.totalMinor, 300000 - 15000 + 5000);
  const { r: list } = await one(
    "SELECT admin_orders_document(NULL,'LOYAL',25,0) AS r",
  );
  assert.ok(list.items.every((item) => 'discountMinor' in item));

  // Counting only the last 12 months leaves old orders out
  await db.query(
    "UPDATE orders SET created_at = now() - interval '2 years' WHERE id = $1",
    [first.id],
  );
  await one('SELECT admin_loyalty_period_save($1,$2,$3)', [
    'year',
    staff,
    randomUUID(),
  ]);
  const { r: yearly } = await one("SELECT checkout_document($1,'ru') AS r", [
    customer,
  ]);
  assert.equal(yearly.level.spentMinor, 300000);
  assert.equal(yearly.level.discountPercent, 0);
});
