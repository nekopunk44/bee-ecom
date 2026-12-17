import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
let actor, category, product;
const source = await readFile(
  new URL(
    '../services/api/src/modules/catalog/CatalogRepository.cpp',
    import.meta.url,
  ),
  'utf8',
);
const sql = [...source.matchAll(/R"SQL\(([\s\S]*?)\)SQL"/g)].map(
  (match) => match[1],
);
const draft = () => ({
  slug: 'dadan-test',
  status: 'active',
  brandId: null,
  categoryIds: [category],
  translations: {
    ru: {
      name: 'Улей Дадан',
      description: 'Деревянный улей для пасеки',
      seoTitle: '',
      seoDescription: '',
    },
    ro: {
      name: 'Stup Dadant',
      description: 'Stup din lemn',
      seoTitle: '',
      seoDescription: '',
    },
  },
  variants: [
    {
      sku: 'TEST-DADAN-10',
      name: '10 рамок',
      priceMinor: 125050,
      active: true,
      attributes: {},
    },
  ],
  mediaIds: [],
});
async function save(value, id = null, revision = null) {
  return (
    await db.query(
      'SELECT catalog_save($1::jsonb,$2::uuid,$3::uuid,$4::uuid,$5::integer) AS document',
      [JSON.stringify(value), actor, randomUUID(), id, revision],
    )
  ).rows[0].document;
}
before(async () => {
  const directory = new URL('../database/migrations/', import.meta.url);
  for (const name of (await readdir(directory))
    .filter((name) => name.endsWith('.sql'))
    .sort())
    await db.exec(await readFile(new URL(name, directory), 'utf8'));
  actor = (
    await db.query(
      "INSERT INTO users(email,password_hash) VALUES('catalog-test@example.test','unusable-test-hash') RETURNING id",
    )
  ).rows[0].id;
  category = (
    await db.query(sql[3], [
      JSON.stringify({ slug: 'hives', nameRu: 'Ульи', nameRo: 'Stupi' }),
      actor,
      randomUUID(),
    ])
  ).rows[0].id;
});
after(() => db.close());
test('all migrations execute; catalog write preserves translations and integer money', async () => {
  product = await save(draft());
  assert.equal(product.translations.ro.name, 'Stup Dadant');
  assert.equal(product.variants[0].priceMinor, 125050);
  assert.equal(product.revision, 1);
  assert.equal(
    (
      await db.query(
        'SELECT count(*)::int AS count FROM audit_logs WHERE entity_id=$1',
        [product.id],
      )
    ).rows[0].count,
    1,
  );
});
test('actual repository query searches, filters, sorts and paginates public records', async () => {
  const query = (q, cat = '', min = 0, max = 100000000, page = 1, hive = '') =>
    db.query(sql[0], [
      'ru',
      false,
      q,
      cat,
      '',
      min,
      max,
      'price_asc',
      12,
      (page - 1) * 12,
      page,
      '',
      hive,
    ]);
  assert.equal(
    JSON.parse((await query('Дадан', category)).rows[0].document).total,
    1,
  );
  assert.equal(
    JSON.parse((await query('', '', 125051)).rows[0].document).total,
    0,
  );
  assert.equal(
    JSON.parse((await query('', '', 0, 100000000, 2)).rows[0].document).items
      .length,
    0,
  );
  assert.equal(
    JSON.parse((await query("%' OR 1=1 --")).rows[0].document).total,
    0,
  );
  // Фасеты: каждый не учитывает собственный фильтр.
  const all = JSON.parse((await query('')).rows[0].document).facets;
  assert.deepEqual(all.categories, [{ id: category, count: 1 }]);
  assert.deepEqual(all.brands, []);
  assert.equal(all.price.min, 125050);
  assert.equal(all.price.max, 125050);
  assert.equal(all.price.histogram.length, 24);
  assert.equal(all.price.histogram[0], 1);
  assert.equal(
    all.price.histogram.reduce((sum, count) => sum + count, 0),
    1,
  );
  const dearer = JSON.parse(
    (await query('', '', 125051)).rows[0].document,
  ).facets;
  assert.deepEqual(dearer.categories, []);
  assert.equal(dearer.price.min, 125050);
  const none = JSON.parse((await query('нет-такого')).rows[0].document).facets;
  assert.equal(none.price, null);
  const metadata = JSON.parse(
    (await db.query(sql[1], ['ro'])).rows[0].document,
  );
  assert.equal(metadata.categories[0].name, 'Stupi');
});
test('stale revision cannot overwrite a product or add an audit record', async () => {
  const changed = draft();
  changed.translations.ru.name = 'Улей после правки';
  changed.variants[0].id = product.variants[0].id;
  const updated = await save(changed, product.id, 1);
  assert.equal(updated.revision, 2);
  const conflict = await save(draft(), product.id, 1);
  assert.equal(conflict.failure, 'REVISION_CONFLICT');
  assert.equal(
    (await db.query('SELECT catalog_document($1) AS document', [product.id]))
      .rows[0].document.translations.ru.name,
    'Улей после правки',
  );
  assert.equal(
    (
      await db.query(
        'SELECT count(*)::int AS count FROM audit_logs WHERE entity_id=$1',
        [product.id],
      )
    ).rows[0].count,
    2,
  );
});
test('duplicate SKU rolls back product creation and audit changes', async () => {
  const duplicate = draft();
  duplicate.slug = 'duplicate-sku';
  const result = await save(duplicate);
  assert.equal(result.failure, 'DUPLICATE_SLUG_OR_SKU');
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int AS count FROM products WHERE slug='duplicate-sku'",
      )
    ).rows[0].count,
    0,
  );
});
test('foreign variant identity and unknown categories cannot partially update product', async () => {
  const invalid = draft();
  invalid.variants[0].id = randomUUID();
  assert.equal(
    (await save(invalid, product.id, 2)).failure,
    'INVALID_REFERENCE',
  );
  invalid.variants[0].id = product.variants[0].id;
  invalid.categoryIds = [randomUUID()];
  assert.equal(
    (await save(invalid, product.id, 2)).failure,
    'INVALID_REFERENCE',
  );
  assert.equal(
    (await db.query('SELECT revision FROM products WHERE id=$1', [product.id]))
      .rows[0].revision,
    2,
  );
});
test('archived products disappear from the public query but remain in admin', async () => {
  const archived = draft();
  archived.status = 'archived';
  archived.variants[0].id = product.variants[0].id;
  await save(archived, product.id, 2);
  const parameters = [
    'ru',
    false,
    '',
    '',
    '',
    0,
    100000000,
    'newest',
    12,
    0,
    1,
    '',
    '',
  ];
  assert.equal(
    JSON.parse((await db.query(sql[0], parameters)).rows[0].document).total,
    0,
  );
  parameters[1] = true;
  const admin = JSON.parse(
    (await db.query(sql[0], parameters)).rows[0].document,
  );
  assert.equal(admin.total, 1);
  assert.equal(admin.facets, undefined);
  // Без остатков на складах — нули и пустой список.
  assert.deepEqual(admin.items[0].stock, {
    onHand: 0,
    reserved: 0,
    warehouses: [],
  });
  // Вкладки статуса в админке: архив находится, на витрине — нет.
  parameters[11] = 'archived';
  assert.equal(
    JSON.parse((await db.query(sql[0], parameters)).rows[0].document).total,
    1,
  );
  parameters[11] = 'active';
  assert.equal(
    JSON.parse((await db.query(sql[0], parameters)).rows[0].document).total,
    0,
  );
  // Публичный список статус не слушает: архивного товара там нет в любом случае.
  parameters[1] = false;
  parameters[11] = 'archived';
  assert.equal(
    JSON.parse((await db.query(sql[0], parameters)).rows[0].document).total,
    0,
  );
});
test('the admin list shows stock in total and per warehouse', async () => {
  const warehouse = (
    await db.query(
      "INSERT INTO warehouses(code,name) VALUES('chisinau','Кишинёв, основной склад') RETURNING id",
    )
  ).rows[0].id;
  await db.query(
    'INSERT INTO inventory_balances(warehouse_id,variant_id,on_hand,reserved) VALUES($1,$2,7,2)',
    [warehouse, product.variants[0].id],
  );
  const admin = JSON.parse(
    (
      await db.query(sql[0], [
        'ru',
        true,
        '',
        '',
        '',
        0,
        100000000,
        'newest',
        12,
        0,
        1,
        '',
        '',
      ])
    ).rows[0].document,
  );
  assert.deepEqual(admin.items[0].stock, {
    onHand: 7,
    reserved: 2,
    warehouses: [
      {
        code: 'chisinau',
        name: 'Кишинёв, основной склад',
        onHand: 7,
        reserved: 2,
      },
    ],
  });
});
test('hive systems: a variant keeps its systems and the public list keeps what fits the hive', async () => {
  const make = (slug, variants) => ({
    ...draft(),
    slug,
    variants: variants.map(([sku, hiveSystems, active = true], i) => ({
      sku,
      name: `Исполнение ${i + 1}`,
      priceMinor: 1000 + i,
      active,
      attributes: {},
      ...(hiveSystems ? { hiveSystems } : {}),
    })),
  });
  const fits = async (hive) =>
    JSON.parse(
      (
        await db.query(sql[0], [
          'ru',
          false,
          '',
          '',
          '',
          0,
          100000000,
          'newest',
          12,
          0,
          1,
          '',
          hive,
        ])
      ).rows[0].document,
    )
      .items.map((item) => item.slug)
      .sort();
  const wax = await save(
    make('voshchina', [
      ['WAX-D', ['horizontal', 'dadant']],
      ['WAX-R', ['langstroth']],
    ]),
  );
  // Системы идут в порядке справочника, а не в порядке черновика.
  assert.deepEqual(
    wax.variants.map((variant) => variant.hiveSystems),
    [['dadant', 'horizontal'], ['langstroth']],
  );
  await save(make('ramka-ruta', [['FRAME-R', ['langstroth']]]));
  await save(make('dymar', [['SMOKER', null]]));
  assert.deepEqual(await fits(''), ['dymar', 'ramka-ruta', 'voshchina']);
  // Дымарь ни к какой системе не привязан, поэтому подходит к любому улью.
  assert.deepEqual(await fits('dadant'), ['dymar', 'voshchina']);
  assert.deepEqual(await fits('langstroth'), [
    'dymar',
    'ramka-ruta',
    'voshchina',
  ]);
  assert.deepEqual(await fits('horizontal'), ['dymar', 'voshchina']);
  // Неактивное исполнение не делает товар подходящим.
  const withoutRuta = make('voshchina', [
    ['WAX-D', ['horizontal', 'dadant']],
    ['WAX-R', ['langstroth'], false],
  ]);
  withoutRuta.variants.forEach((variant, i) => {
    variant.id = wax.variants[i].id;
  });
  await save(withoutRuta, wax.id, wax.revision);
  assert.deepEqual(await fits('langstroth'), ['dymar', 'ramka-ruta']);
  // Неизвестная система отклоняется целиком, а без списка исполнение подходит к любому улью.
  assert.equal(
    (await save(make('ramka-x', [['FRAME-X', ['warre']]]))).failure,
    'INVALID_REFERENCE',
  );
  const cleared = make('voshchina', [['WAX-D'], ['WAX-R', null, false]]);
  cleared.variants.forEach((variant, i) => {
    variant.id = wax.variants[i].id;
  });
  const universal = await save(cleared, wax.id, wax.revision + 1);
  assert.deepEqual(
    universal.variants.map((variant) => variant.hiveSystems),
    [[], []],
  );
  assert.deepEqual(await fits('dadant'), ['dymar', 'voshchina']);
  const metadata = JSON.parse(
    (await db.query(sql[1], ['ro'])).rows[0].document,
  );
  assert.deepEqual(metadata.hiveSystems, [
    {
      code: 'dadant',
      name: 'Dadant',
      frameWidthMm: 435,
      frameHeightMm: 300,
      superFrameHeightMm: 145,
      framesPerHive: 12,
    },
    {
      code: 'langstroth',
      name: 'Langstroth',
      frameWidthMm: 435,
      frameHeightMm: 230,
      superFrameHeightMm: 145,
      framesPerHive: 10,
    },
    {
      code: 'horizontal',
      name: 'Stup orizontal',
      frameWidthMm: 435,
      frameHeightMm: 300,
      superFrameHeightMm: null,
      framesPerHive: 20,
    },
  ]);
});
