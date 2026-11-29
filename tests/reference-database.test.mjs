import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
let actor, used, empty, brand, product;

const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

before(async () => {
  const directory = new URL('../database/migrations/', import.meta.url);
  for (const name of (await readdir(directory))
    .filter((file) => file.endsWith('.sql'))
    .sort())
    await db.exec(await readFile(new URL(name, directory), 'utf8'));
  actor = (
    await one(
      "INSERT INTO users(email,password_hash) VALUES('refs@example.test','test') RETURNING id",
    )
  ).id;
  used = (
    await one("INSERT INTO categories(slug) VALUES('hives') RETURNING id")
  ).id;
  empty = (
    await one("INSERT INTO categories(slug) VALUES('tools') RETURNING id")
  ).id;
  await db.query(
    "INSERT INTO category_translations VALUES ($1,'ru','Ульи'),($1,'ro','Stupi'),($2,'ru','Инструмент'),($2,'ro','Unelte')",
    [used, empty],
  );
  brand = (
    await one(
      "INSERT INTO brands(slug,name) VALUES('apilemn','ApiLemn') RETURNING id",
    )
  ).id;
  product = (
    await one(
      "INSERT INTO products(slug,status,brand_id) VALUES('hive-one','active',$1) RETURNING id",
      [brand],
    )
  ).id;
  await db.query('INSERT INTO product_categories VALUES($1,$2)', [
    product,
    used,
  ]);
  await db.query(
    "INSERT INTO product_attributes(code,name_ru,name_ro,unit) VALUES('frames','Рамок','Rame','шт')",
  );
});
after(() => db.close());

const update = (kind, key, body) =>
  one('SELECT admin_reference_update($1,$2,$3,$4,$5) AS r', [
    kind,
    key,
    JSON.stringify(body),
    actor,
    randomUUID(),
  ]).then((row) => row.r);
const remove = (kind, key) =>
  one('SELECT admin_reference_delete($1,$2,$3,$4) AS r', [
    kind,
    key,
    actor,
    randomUUID(),
  ]).then((row) => row.r);

test('references list both names and how many products use each', async () => {
  const { r } = await one('SELECT admin_references_document() AS r');
  assert.deepEqual(
    r.categories.map((c) => [c.nameRu, c.nameRo, c.products]),
    [
      ['Инструмент', 'Unelte', 0],
      ['Ульи', 'Stupi', 1],
    ],
  );
  assert.deepEqual(r.brands, [
    { id: brand, slug: 'apilemn', name: 'ApiLemn', products: 1 },
  ]);
  assert.deepEqual(r.attributes, [
    {
      code: 'frames',
      nameRu: 'Рамок',
      nameRo: 'Rame',
      unit: 'шт',
      products: 0,
    },
  ]);
});

test('a reference is edited in place and keeps its address unique', async () => {
  assert.deepEqual(
    await update('categories', empty, {
      slug: 'unelte',
      nameRu: 'Дымари и инструмент',
      nameRo: 'Afumătoare și unelte',
    }),
    { id: empty },
  );
  const names = (
    await db.query(
      'SELECT locale, name FROM category_translations WHERE category_id=$1 ORDER BY locale',
      [empty],
    )
  ).rows;
  assert.deepEqual(names, [
    { locale: 'ro', name: 'Afumătoare și unelte' },
    { locale: 'ru', name: 'Дымари и инструмент' },
  ]);
  assert.deepEqual(
    await update('categories', empty, {
      slug: 'hives',
      nameRu: 'x',
      nameRo: 'y',
    }),
    { failure: 'CONFLICT' },
  );
  assert.deepEqual(
    await update('brands', brand, { slug: 'api-lemn', name: 'Api Lemn' }),
    { id: brand },
  );
  assert.deepEqual(
    await update('attributes', 'frames', {
      nameRu: 'Количество рамок',
      nameRo: 'Număr de rame',
      unit: 'шт',
    }),
    { id: 'frames' },
  );
  assert.deepEqual(
    await update('brands', randomUUID(), { slug: 'none', name: 'None' }),
    { failure: 'NOT_FOUND' },
  );
  const audit = await one(
    "SELECT count(*)::int AS n FROM audit_logs WHERE action IN ('category.updated','brand.updated','attribute.updated')",
  );
  assert.equal(audit.n, 3);
});

test('only an unused reference can be deleted', async () => {
  assert.deepEqual(await remove('categories', used), { failure: 'IN_USE' });
  assert.deepEqual(await remove('brands', brand), { failure: 'IN_USE' });
  assert.deepEqual(await remove('categories', empty), { deleted: true });
  assert.deepEqual(await remove('attributes', 'frames'), { deleted: true });
  assert.deepEqual(await remove('categories', empty), {
    failure: 'NOT_FOUND',
  });
  const { r } = await one('SELECT admin_references_document() AS r');
  assert.deepEqual(
    r.categories.map((c) => c.slug),
    ['hives'],
  );
  assert.deepEqual(r.attributes, []);
});
