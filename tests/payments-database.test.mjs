import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
let variant;
const courier = {
  deliveryMethod: 'courier',
  recipientName: 'Pay Customer',
  phone: '069 777 333',
  address: 'str. Test 3, ap. 3',
};
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

before(async () => {
  const directory = new URL('../database/migrations/', import.meta.url);
  for (const name of (await readdir(directory))
    .filter((f) => f.endsWith('.sql'))
    .sort())
    await db.exec(await readFile(new URL(name, directory), 'utf8'));
  const product = (
    await one(
      "INSERT INTO products(slug,status) VALUES('pay-hive','active') RETURNING id",
    )
  ).id;
  await db.query(
    "INSERT INTO product_translations(product_id,locale,name) VALUES($1,'ru','Улей'),($1,'ro','Stup')",
    [product],
  );
  variant = (
    await one(
      "INSERT INTO product_variants(product_id,sku,name,price_minor) VALUES($1,'PAY-1','Hive',100000) RETURNING id",
      [product],
    )
  ).id;
  const warehouse = (
    await one(
      "INSERT INTO warehouses(code,name) VALUES('pay-main','Main') RETURNING id",
    )
  ).id;
  await db.query(
    'INSERT INTO inventory_balances(warehouse_id,variant_id,on_hand) VALUES($1,$2,10)',
    [warehouse, variant],
  );
  await db.query('UPDATE shop_settings SET courier_price_minor = 5000');
});
after(() => db.close());

const customer = async (email) =>
  (
    await one(
      'INSERT INTO users(email,password_hash) VALUES($1,$2) RETURNING id',
      [email, 'x'],
    )
  ).id;
const place = async (id, paymentMethod, key = randomUUID()) => {
  await db.query("SELECT customer_cart_set_item($1,$2,1,'ru')", [id, variant]);
  return (
    await one("SELECT order_place_paid($1,$2,$3::jsonb,'ru') AS r", [
      id,
      key,
      JSON.stringify({ ...courier, paymentMethod }),
    ])
  ).r;
};
const pay = (id, order, outcome) =>
  one('SELECT customer_payment_test($1,$2,$3) AS r', [id, order, outcome]).then(
    (row) => row.r,
  );
const reserved = () =>
  one('SELECT reserved FROM inventory_balances WHERE variant_id = $1', [
    variant,
  ]).then((row) => Number(row.reserved));

test('an order paid on delivery has no payment', async () => {
  const order = await place(await customer('pay-cash@example.test'));
  assert.equal(order.paymentMethod, 'on_delivery');
  assert.equal(order.payment, null);
});

test('an online order waits for the payment and is paid on the test page', async () => {
  const id = await customer('pay-online@example.test');
  const key = randomUUID();
  const order = await place(id, 'online', key);
  assert.equal(order.paymentMethod, 'online');
  assert.equal(order.payment.status, 'pending');
  assert.equal(order.payment.provider, 'test');
  // 1 000 L of goods and 50 L for the courier
  assert.equal(order.payment.amountMinor, 105000);
  assert.equal(order.payment.coversDelivery, true);

  const replay = (
    await one("SELECT order_place_paid($1,$2,$3::jsonb,'ru') AS r", [
      id,
      key,
      JSON.stringify({ ...courier, paymentMethod: 'online' }),
    ])
  ).r;
  assert.equal(
    replay.payment.id,
    order.payment.id,
    'a replay keeps the payment',
  );
  assert.equal(order.replayed, false);
  assert.equal(replay.replayed, true, 'the API answers a replay with 200');

  const paid = await pay(id, order.id, 'paid');
  assert.equal(paid.payment.status, 'paid');
  assert.ok(paid.payment.paidAt);
  assert.equal((await pay(id, order.id, 'paid')).payment.status, 'paid');
  const list = (await one('SELECT customer_orders_document($1) AS r', [id])).r;
  assert.equal(list.items[0].paymentStatus, 'paid');
});

test('a refused payment can be tried again; a stranger cannot pay', async () => {
  const id = await customer('pay-retry@example.test');
  const order = await place(id, 'online');
  assert.equal((await pay(id, order.id, 'failed')).payment.status, 'failed');
  assert.deepEqual(await pay(id, order.id, 'paid'), {
    failure: 'PAYMENT_NOT_PENDING',
  });
  const retried = (
    await one('SELECT customer_payment_retry($1,$2) AS r', [id, order.id])
  ).r;
  assert.equal(retried.payment.status, 'pending');
  assert.equal(retried.payment.attempts, 2);
  const stranger = await customer('pay-stranger@example.test');
  assert.deepEqual(await pay(stranger, order.id, 'paid'), {
    failure: 'NOT_FOUND',
  });
});

test('an order not paid in time is cancelled and its stock goes back', async () => {
  const id = await customer('pay-late@example.test');
  const before = await reserved();
  const order = await place(id, 'online');
  assert.equal(await reserved(), before + 1);
  await db.query(
    "UPDATE payments SET expires_at = now() - interval '1 minute' WHERE order_id = $1",
    [order.id],
  );
  assert.deepEqual(await pay(id, order.id, 'paid'), {
    failure: 'PAYMENT_EXPIRED',
  });
  const expired = Number((await one('SELECT payments_expire(10) AS r')).r);
  assert.ok(expired >= 1);
  const after = (await one('SELECT order_document($1) AS r', [order.id])).r;
  assert.equal(after.status, 'cancelled');
  assert.equal(after.payment.status, 'expired');
  assert.equal(await reserved(), before);
});

test('a paid order that is cancelled is refunded; online payment can be turned off', async () => {
  const id = await customer('pay-refund@example.test');
  const order = await place(id, 'online');
  await pay(id, order.id, 'paid');
  const cancelled = (
    await one('SELECT order_cancel($1,$2) AS r', [id, order.id])
  ).r;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.payment.status, 'refunded');
  assert.ok(cancelled.payment.refundedAt);

  await db.query('UPDATE shop_settings SET online_payment = false');
  const off = await place(await customer('pay-off@example.test'), 'online');
  assert.deepEqual(off, { failure: 'PAYMENT_UNAVAILABLE' });
  const doc = (
    await one("SELECT checkout_document($1,'ru') AS r", [
      await customer('pay-look@example.test'),
    ])
  ).r;
  assert.equal(doc.onlinePayment, false);
  await db.query('UPDATE shop_settings SET online_payment = true');
});

test('staff confirm an online order only after it is paid, and may cancel it before', async () => {
  const id = await customer('pay-staff@example.test');
  const move = async (order, from, to) =>
    (
      await one('SELECT order_transition_paid($1,$2,$3,$4::jsonb) AS r', [
        id,
        order,
        randomUUID(),
        JSON.stringify({ from, to }),
      ])
    ).r;

  const waiting = await place(id, 'online');
  assert.deepEqual(await move(waiting.id, 'new', 'confirmed'), {
    failure: 'PAYMENT_NOT_PAID',
  });
  await pay(id, waiting.id, 'failed');
  assert.deepEqual(await move(waiting.id, 'new', 'confirmed'), {
    failure: 'PAYMENT_NOT_PAID',
  });
  const cancelled = await move(waiting.id, 'new', 'cancelled');
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.payment.status, 'expired');

  const paid = await place(id, 'online');
  await pay(id, paid.id, 'paid');
  assert.equal((await move(paid.id, 'new', 'confirmed')).status, 'confirmed');

  const cash = await place(id, 'on_delivery');
  assert.equal((await move(cash.id, 'new', 'confirmed')).status, 'confirmed');
});
