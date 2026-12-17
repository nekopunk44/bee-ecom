import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

// The apiary configurator (ADR 0015) on a small catalog: one product per place,
// with the prices and stock chosen so that each rule decides something.
const db = new PGlite();
let actor, category, warehouse;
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
const metadataQuery = sql[1];
const kitQuery = sql.at(-1);

const variant = (sku, priceMinor, extra = {}) => ({
  sku,
  name: sku,
  priceMinor,
  active: true,
  attributes: {},
  ...extra,
});
const draft = (slug, apiarySlot, variants) => ({
  slug,
  status: 'active',
  brandId: null,
  apiarySlot,
  categoryIds: [category],
  translations: {
    ru: {
      name: `Товар ${slug}`,
      description: '',
      seoTitle: '',
      seoDescription: '',
    },
    ro: {
      name: `Produs ${slug}`,
      description: '',
      seoTitle: '',
      seoDescription: '',
    },
  },
  variants,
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
async function stock(product, units) {
  for (const [index, onHand] of units.entries())
    await db.query(
      'INSERT INTO inventory_balances(warehouse_id,variant_id,on_hand) VALUES($1,$2,$3)',
      [warehouse, product.variants[index].id, onHand],
    );
}
async function kit(budget, hive, colonies, owned = '', locale = 'ru') {
  return JSON.parse(
    (await db.query(kitQuery, [budget, hive, colonies, owned, locale])).rows[0]
      .document,
  );
}
const slots = (result) => result.lines.map((line) => line.slot);
const reasons = (result) =>
  Object.fromEntries(result.skipped.map((item) => [item.slot, item.reason]));

before(async () => {
  const directory = new URL('../database/migrations/', import.meta.url);
  for (const name of (await readdir(directory))
    .filter((name) => name.endsWith('.sql'))
    .sort())
    await db.exec(await readFile(new URL(name, directory), 'utf8'));
  actor = (
    await db.query(
      "INSERT INTO users(email,password_hash) VALUES('apiary-test@example.test','unusable-test-hash') RETURNING id",
    )
  ).rows[0].id;
  category = (
    await db.query(sql[3], [
      JSON.stringify({ slug: 'all', nameRu: 'Всё', nameRo: 'Tot' }),
      actor,
      randomUUID(),
    ])
  ).rows[0].id;
  warehouse = (
    await db.query(
      "INSERT INTO warehouses(code,name) VALUES('chisinau','Кишинёв') RETURNING id",
    )
  ).rows[0].id;
  // The Langstroth body is cheaper but must never reach a Dadant kit.
  await stock(
    await save(
      draft('hive', 'hive', [
        variant('HIVE-D', 245000, { hiveSystems: ['dadant'] }),
        variant('HIVE-R', 89000, { hiveSystems: ['langstroth'] }),
      ]),
    ),
    [10, 10],
  );
  // 24 frames for two Dadant hives: 24 singles cost 60000, three boxes of ten 58500.
  await stock(
    await save(
      draft('frame', 'frame', [
        variant('FRAME-1', 2500, { hiveSystems: ['dadant'] }),
        variant('FRAME-10', 19500, { hiveSystems: ['dadant'], packSize: 10 }),
      ]),
    ),
    [500, 50],
  );
  await stock(
    await save(draft('wax', 'foundation', [variant('WAX', 32000)])),
    [20],
  );
  // The cheaper smoker is sold out.
  await stock(
    await save(
      draft('smoker', 'smoker', [
        variant('SMOKER-A', 29000),
        variant('SMOKER-B', 38000),
      ]),
    ),
    [0, 3],
  );
  await stock(
    await save(draft('chisel', 'hive_tool', [variant('CHISEL', 12000)])),
    [5],
  );
  await stock(
    await save(draft('veil', 'protection', [variant('VEIL', 15500)])),
    [5],
  );
  await stock(
    await save(draft('gloves', 'gloves', [variant('GLOVES', 18000)])),
    [5],
  );
  await stock(
    await save(
      draft('super', 'super', [
        variant('SUPER-D', 64000, { hiveSystems: ['dadant'] }),
      ]),
    ),
    [10],
  );
  await stock(
    await save(
      draft('super-frame', 'super_frame', [
        variant('SFRAME', 1700, { hiveSystems: ['dadant', 'langstroth'] }),
      ]),
    ),
    [500],
  );
  await stock(
    await save(draft('extractor', 'extractor', [variant('EXTR', 279000)])),
    [2],
  );
  // Not in the configurator: no place.
  await stock(await save(draft('gift', null, [variant('GIFT', 100)])), [5]);
});
after(() => db.close());

test('metadata lists the places in order and frames per hive', async () => {
  const metadata = JSON.parse(
    (await db.query(metadataQuery, ['ro'])).rows[0].document,
  );
  assert.deepEqual(
    metadata.hiveSystems.map((system) => system.framesPerHive),
    [12, 10, 20],
  );
  assert.equal(metadata.apiarySlots.length, 15);
  assert.deepEqual(metadata.apiarySlots[0], {
    code: 'hive',
    name: 'Stup',
    note: 'Un stup sau un corp pentru fiecare familie.',
    required: true,
  });
  assert.equal(metadata.apiarySlots.at(-1).required, false);
});

test('a generous budget buys every place that has a product, cheapest first', async () => {
  const result = await kit(2000000, 'dadant', 2);
  assert.deepEqual(slots(result), [
    'hive',
    'frame',
    'foundation',
    'smoker',
    'hive_tool',
    'protection',
    'gloves',
    'super',
    'super_frame',
    'extractor',
  ]);
  const line = Object.fromEntries(
    result.lines.map((item) => [item.slot, item]),
  );
  assert.equal(line.hive.sku, 'HIVE-D');
  assert.equal(line.hive.quantity, 2);
  // Boxes win: 3 × 19500 for 24 frames.
  assert.deepEqual(
    [
      line.frame.sku,
      line.frame.units,
      line.frame.packSize,
      line.frame.quantity,
    ],
    ['FRAME-10', 24, 10, 3],
  );
  assert.equal(line.frame.totalMinor, 58500);
  assert.equal(line.frame.basis, 'frame');
  assert.equal(line.hive.basis, 'colony');
  assert.equal(line.smoker.basis, 'apiary');
  assert.equal(line.smoker.sku, 'SMOKER-B');
  assert.equal(line.super_frame.units, 24);
  assert.equal(line.hive.productName, 'Товар hive');
  assert.equal(
    result.totalMinor,
    result.lines.reduce((sum, item) => sum + item.totalMinor, 0),
  );
  assert.equal(
    result.requiredMinor,
    490000 + 58500 + 64000 + 38000 + 12000 + 15500,
  );
  assert.equal(result.fits, true);
  assert.equal(result.complete, true);
  assert.equal(result.shortfallMinor, 0);
  assert.equal(result.maxColonies, null);
  assert.deepEqual(result.hiveSystem, {
    code: 'dadant',
    name: 'Дадан',
    framesPerHive: 12,
  });
  assert.deepEqual(reasons(result), {
    feeder: 'unavailable',
    feed: 'unavailable',
    uncapping: 'unavailable',
    honey_tank: 'unavailable',
    swarm_box: 'unavailable',
  });
});

test('optional places wait for the budget and say what they would cost', async () => {
  // Required: 678000. Gloves fit, the super (128000) does not, super frames then
  // have no super, and the extractor is too dear.
  const result = await kit(700000, 'dadant', 2);
  assert.equal(result.requiredMinor, 678000);
  assert.deepEqual(slots(result).slice(6), ['gloves']);
  assert.equal(result.totalMinor, 696000);
  const skipped = Object.fromEntries(
    result.skipped.map((item) => [item.slot, item]),
  );
  assert.deepEqual(skipped.super, {
    slot: 'super',
    reason: 'budget',
    costMinor: 128000,
  });
  assert.deepEqual(skipped.super_frame, {
    slot: 'super_frame',
    reason: 'needs',
    needs: 'super',
  });
  assert.equal(skipped.extractor.reason, 'budget');
});

test('a short budget still lists the required places and how many colonies it covers', async () => {
  const result = await kit(400000, 'dadant', 2);
  assert.equal(result.fits, false);
  assert.equal(result.shortfallMinor, 678000 - 400000);
  // One colony: 245000 + 12 single frames 30000 + 32000 + 38000 + 12000 + 15500.
  assert.equal(result.maxColonies, 1);
  assert.deepEqual(slots(result), [
    'hive',
    'frame',
    'foundation',
    'smoker',
    'hive_tool',
    'protection',
  ]);
  assert.equal(reasons(result).gloves, 'budget');
  assert.equal((await kit(100000, 'dadant', 2)).maxColonies, 0);
});

test('owned places are skipped and still count for the places that need them', async () => {
  const result = await kit(2000000, 'dadant', 1, 'smoker,super');
  assert.equal(reasons(result).smoker, 'owned');
  assert.equal(reasons(result).super, 'owned');
  assert.ok(slots(result).includes('super_frame'));
  assert.ok(!slots(result).includes('smoker'));
});

test('a system without supers or without a hive in stock says so', async () => {
  const result = await kit(2000000, 'horizontal', 1, '', 'ro');
  assert.equal(reasons(result).hive, 'unavailable');
  assert.equal(reasons(result).frame, 'unavailable');
  assert.equal(reasons(result).super, 'no_supers');
  assert.equal(reasons(result).super_frame, 'no_supers');
  assert.equal(result.complete, false);
  assert.equal(result.hiveSystem.name, 'Stup orizontal');
  assert.equal(result.hiveSystem.framesPerHive, 20);
  // The Langstroth kit takes the Langstroth body and no Dadant frame.
  const langstroth = await kit(2000000, 'langstroth', 1);
  assert.equal(langstroth.lines[0].sku, 'HIVE-R');
  assert.equal(reasons(langstroth).frame, 'unavailable');
});

test('unknown systems and places are refused', async () => {
  assert.deepEqual(await kit(1000, 'national', 1), {
    failure: 'UNKNOWN_SYSTEM',
  });
  assert.deepEqual(await kit(1000, 'dadant', 1, 'smoker,teapot'), {
    failure: 'UNKNOWN_SLOT',
  });
});

test('a draft keeps its place and pack sizes unless it names them', async () => {
  const created = await save(
    draft('frames-keep', 'frame', [
      variant('KEEP-10', 19000, { packSize: 10 }),
    ]),
  );
  assert.equal(created.apiarySlot, 'frame');
  assert.equal(created.variants[0].packSize, 10);
  // An older admin sends neither key: both stay.
  const { apiarySlot, ...older } = draft('frames-keep', 'frame', [
    { ...variant('KEEP-10', 19500), id: created.variants[0].id },
  ]);
  assert.equal(apiarySlot, 'frame');
  const kept = await save(older, created.id, created.revision);
  assert.equal(kept.apiarySlot, 'frame');
  assert.equal(kept.variants[0].packSize, 10);
  assert.equal(kept.variants[0].priceMinor, 19500);
  // null takes the product out of the configurator.
  const cleared = await save(
    { ...older, apiarySlot: null },
    created.id,
    kept.revision,
  );
  assert.equal(cleared.apiarySlot, null);
  assert.deepEqual(
    await save(
      { ...older, apiarySlot: 'teapot' },
      created.id,
      cleared.revision,
    ),
    { failure: 'INVALID_REFERENCE' },
  );
  assert.deepEqual(
    await save(
      draft('frames-zero', 'frame', [variant('ZERO', 100, { packSize: 0 })]),
    ),
    { failure: 'INVALID_REFERENCE' },
  );
});
