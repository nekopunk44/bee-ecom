import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
let staff, variant;
const courier = {
  deliveryMethod: 'courier',
  recipientName: 'Bonus Customer',
  phone: '069 555 111',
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
      "INSERT INTO users(email,password_hash) VALUES('bonus-staff@example.test','x') RETURNING id",
    )
  ).id;
  const product = (
    await one(
      "INSERT INTO products(slug,status) VALUES('bonus-hive','active') RETURNING id",
    )
  ).id;
  await db.query(
    "INSERT INTO product_translations(product_id,locale,name) VALUES($1,'ru','Улей'),($1,'ro','Stup')",
    [product],
  );
  variant = (
    await one(
      "INSERT INTO product_variants(product_id,sku,name,price_minor) VALUES($1,'BONUS-1','Hive',100000) RETURNING id",
      [product],
    )
  ).id;
  const warehouse = (
    await one(
      "INSERT INTO warehouses(code,name) VALUES('bonus-main','Main') RETURNING id",
    )
  ).id;
  await db.query(
    'INSERT INTO inventory_balances(warehouse_id,variant_id,on_hand) VALUES($1,$2,100)',
    [warehouse, variant],
  );
  await one('SELECT admin_bonus_save($1::jsonb,$2,$3)', [
    JSON.stringify({
      enabled: true,
      earnPercent: 3,
      payPercent: 30,
      signupPoints: 100,
      expireMonths: 12,
      excludePaid: true,
    }),
    staff,
    randomUUID(),
  ]);
});
after(() => db.close());

const customer = async (email) => {
  const id = (
    await one(
      'INSERT INTO users(email,password_hash) VALUES($1,$2) RETURNING id',
      [email, 'x'],
    )
  ).id;
  await db.query(
    "INSERT INTO user_roles(user_id,role_code) VALUES($1,'CUSTOMER')",
    [id],
  );
  return id;
};
const balance = (id) =>
  one('SELECT bonus_balance($1) AS b', [id]).then((row) => row.b);
const place = async (id, useBonus) => {
  await db.query("SELECT customer_cart_set_item($1,$2,1,'ru')", [id, variant]);
  await db.query('SELECT checkout_use_bonus($1,$2)', [id, useBonus]);
  const { r } = await one("SELECT order_place($1,$2,$3::jsonb,'ru') AS r", [
    id,
    randomUUID(),
    JSON.stringify(courier),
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

test('welcome points pay part of an order and a received order earns new ones', async () => {
  const id = await customer('bonus-one@example.test');
  assert.equal(await balance(id), 100);

  // Checkout shows what may be spent: up to 30% of 1 000 L, but only 100 points exist
  await db.query("SELECT customer_cart_set_item($1,$2,1,'ru')", [id, variant]);
  const { r: checkout } = await one("SELECT checkout_document($1,'ru') AS r", [
    id,
  ]);
  assert.deepEqual(checkout.bonus, {
    enabled: true,
    balance: 100,
    usable: 100,
    use: false,
    earnPercent: 3,
  });

  const order = await place(id, true);
  assert.equal(order.bonusMinor, 10000);
  assert.equal(await balance(id), 0);
  const { r: cart } = await one("SELECT checkout_document($1,'ru') AS r", [id]);
  assert.equal(cart.bonus.use, false, 'the choice resets after the order');

  await complete(order);
  const { r: doc } = await one('SELECT order_document($1) AS r', [order.id]);
  assert.equal(doc.totalMinor, 100000 - 10000 + 5000);
  // 3% of 900 L paid with money, not of the 100 points
  assert.equal(await balance(id), 27);
});

test('a cancelled order gives the points back, and old points expire', async () => {
  const id = await customer('bonus-two@example.test');
  const order = await place(id, true);
  assert.equal(await balance(id), 0);
  await move(order.id, 'new', 'cancelled');
  assert.equal(await balance(id), 100);
  await move(order.id, 'cancelled', 'cancelled').catch(() => {});
  assert.equal(await balance(id), 100, 'refunded once');

  await db.query(
    "UPDATE bonus_entries SET expires_at = now() - interval '1 day' WHERE customer_id = $1",
    [id],
  );
  assert.equal(await balance(id), 0);
});

test('staff add and take points, never below zero', async () => {
  const id = await customer('bonus-three@example.test');
  const adjust = (points, reason) =>
    one('SELECT admin_bonus_adjust($1,$2,$3,$4,$5) AS r', [
      id,
      points,
      reason,
      staff,
      randomUUID(),
    ]).then((row) => row.r);
  assert.deepEqual(await adjust(50, 'Извините за задержку'), {
    balance: 150,
  });
  assert.deepEqual(await adjust(-200, 'Ошибка'), {
    failure: 'NOT_ENOUGH_POINTS',
  });
  assert.deepEqual(await adjust(-150, 'Ошибка'), { balance: 0 });
  const { r: found } = await one(
    "SELECT admin_bonus_customers('bonus-three') AS r",
  );
  assert.deepEqual(
    found.map((c) => [c.email, c.balance]),
    [['bonus-three@example.test', 0]],
  );
});

test('switched off, the programme neither gives nor takes points', async () => {
  await one('SELECT admin_bonus_save($1::jsonb,$2,$3)', [
    JSON.stringify({
      enabled: false,
      earnPercent: 3,
      payPercent: 30,
      signupPoints: 100,
      expireMonths: 12,
      excludePaid: true,
    }),
    staff,
    randomUUID(),
  ]);
  const id = await customer('bonus-four@example.test');
  assert.equal(await balance(id), 0);
  const order = await place(id, true);
  assert.equal(order.bonusMinor, 0);
  await complete(order);
  assert.equal(await balance(id), 0);
});
