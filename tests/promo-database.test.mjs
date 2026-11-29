import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
let staff, variant;
const courier = {
  deliveryMethod: 'courier',
  recipientName: 'Promo Customer',
  phone: '069 777 111',
  address: 'str. Test 1, ap. 1',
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
      "INSERT INTO users(email,password_hash) VALUES('promo-staff@example.test','x') RETURNING id",
    )
  ).id;
  const product = (
    await one(
      "INSERT INTO products(slug,status) VALUES('promo-hive','active') RETURNING id",
    )
  ).id;
  await db.query(
    "INSERT INTO product_translations(product_id,locale,name) VALUES($1,'ru','Улей'),($1,'ro','Stup')",
    [product],
  );
  variant = (
    await one(
      "INSERT INTO product_variants(product_id,sku,name,price_minor) VALUES($1,'PROMO-1','Hive',100000) RETURNING id",
      [product],
    )
  ).id;
  const warehouse = (
    await one(
      "INSERT INTO warehouses(code,name) VALUES('promo-main','Main') RETURNING id",
    )
  ).id;
  await db.query(
    'INSERT INTO inventory_balances(warehouse_id,variant_id,on_hand) VALUES($1,$2,100)',
    [warehouse, variant],
  );
  // A level that every customer has from the start: 5% off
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
const promo = (fields) =>
  one('SELECT admin_promo_save(NULL,$1::jsonb,$2,$3) AS r', [
    JSON.stringify({
      kind: 'percent',
      value: 10,
      minOrderMinor: 0,
      perCustomer: null,
      firstOrderOnly: false,
      withLevel: true,
      startsOn: '2026-01-01',
      endsOn: null,
      ...fields,
    }),
    staff,
    randomUUID(),
  ]).then((row) => row.r);
const apply = (id, code, quantity = 1) =>
  db
    .query("SELECT customer_cart_set_item($1,$2,$3,'ru')", [
      id,
      variant,
      quantity,
    ])
    .then(() => one('SELECT checkout_use_promo($1,$2) AS r', [id, code]))
    .then((row) => row.r);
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

test('a percent code adds to the level discount and lands on the order', async () => {
  const saved = await promo({ code: 'med10' });
  assert.equal(saved.code, 'MED10');
  assert.equal(saved.status, 'live');
  const id = await customer('promo-one@example.test');
  assert.deepEqual(await apply(id, ' med10 '), { ok: true });

  const doc = await checkout(id);
  assert.equal(doc.level.discountMinor, 5000);
  // 10% of 950 L left after the level discount
  assert.deepEqual(doc.promo, {
    code: 'MED10',
    discountMinor: 9500,
    failure: null,
  });
  const order = await place(id);
  assert.equal(order.promoCode, 'MED10');
  assert.equal(order.promoMinor, 9500);
  assert.equal(order.discountMinor, 5000);
  const after = await checkout(id);
  assert.equal(after.promo, null, 'the cart forgets the code');
});

test('a sum code without the level replaces the level discount', async () => {
  await promo({
    code: 'MINUS150',
    kind: 'amount',
    value: 15000,
    withLevel: false,
  });
  const id = await customer('promo-two@example.test');
  await apply(id, 'MINUS150');
  const doc = await checkout(id);
  assert.equal(doc.level.discountMinor, 0);
  assert.equal(doc.promo.discountMinor, 15000);
});

test('conditions are explained and a code that does not apply takes nothing', async () => {
  await promo({ code: 'BIG', minOrderMinor: 200000 });
  await promo({ code: 'FIRST', firstOrderOnly: true });
  await promo({ code: 'ONCE', perCustomer: 1 });
  await promo({ code: 'LATER', startsOn: '2099-01-01' });
  const id = await customer('promo-three@example.test');
  assert.deepEqual(await apply(id, 'NOPE'), { failure: 'PROMO_NOT_FOUND' });

  await apply(id, 'BIG');
  assert.equal((await checkout(id)).promo.failure, 'MIN_ORDER');
  await apply(id, 'BIG', 2);
  assert.equal((await checkout(id)).promo.failure, null);

  await apply(id, 'LATER', 1);
  assert.equal((await checkout(id)).promo.failure, 'NOT_STARTED');

  await apply(id, 'ONCE');
  const first = await place(id);
  assert.equal(first.promoCode, 'ONCE');
  await apply(id, 'ONCE');
  assert.equal((await checkout(id)).promo.failure, 'USED_UP');
  await apply(id, 'FIRST');
  const doc = await checkout(id);
  assert.equal(doc.promo.failure, 'FIRST_ORDER');
  assert.equal(doc.promo.discountMinor, 0);
  const second = await place(id);
  assert.equal(second.promoCode, null, 'the order goes through without it');
  assert.equal(second.promoMinor, 0);
});

test('codes stop, restart with new dates, and used ones cannot be deleted', async () => {
  const code = await promo({ code: 'STOPME' });
  const stop = await one('SELECT admin_promo_stop($1,$2,$3) AS r', [
    code.id,
    staff,
    randomUUID(),
  ]);
  assert.equal(stop.r.status, 'done');
  const again = await one('SELECT admin_promo_save($1,$2::jsonb,$3,$4) AS r', [
    code.id,
    JSON.stringify({ ...stop.r, endsOn: '2099-12-31' }),
    staff,
    randomUUID(),
  ]);
  assert.equal(again.r.status, 'live');
  const { r: used } = await one(
    "SELECT id FROM promo_codes WHERE code = 'MED10'",
  ).then((row) =>
    one('SELECT admin_promo_delete($1,$2,$3) AS r', [
      row.id,
      staff,
      randomUUID(),
    ]),
  );
  assert.deepEqual(used, { failure: 'IN_USE' });
  assert.deepEqual(
    (
      await one('SELECT admin_promo_delete($1,$2,$3) AS r', [
        code.id,
        staff,
        randomUUID(),
      ])
    ).r,
    { deleted: true },
  );
  const { r: list } = await one('SELECT admin_promos_document() AS r');
  assert.ok(list.every((p) => p.code !== 'STOPME'));
  assert.equal(list.find((p) => p.code === 'MED10').uses, 1);
});
