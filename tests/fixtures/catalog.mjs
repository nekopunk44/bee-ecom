// Test data only. Never imported by either production application.
// Фото — цветные квадраты в data:, их пропускает CSP витрины и не нужно хранилище.
const picture = (id, color) => ({
  id,
  url: `data:image/svg+xml;base64,${Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${color}"/></svg>`,
  ).toString('base64')}`,
  srcSet: '',
});
export const category = '11111111-1111-4111-8111-111111111111';
export const brand = '44444444-4444-4444-8444-444444444444';
export const metadata = {
  categories: [{ id: category, slug: 'hives', name: 'Ульи' }],
  brands: [{ id: brand, slug: 'apilemn', name: 'ApiLemn' }],
  attributes: [{ code: 'frames', name: 'Количество рамок', unit: 'шт.' }],
  hiveSystems: [
    {
      code: 'dadant',
      name: 'Дадан',
      frameWidthMm: 435,
      frameHeightMm: 300,
      superFrameHeightMm: 145,
      framesPerHive: 12,
    },
    {
      code: 'langstroth',
      name: 'Рута',
      frameWidthMm: 435,
      frameHeightMm: 230,
      superFrameHeightMm: 145,
      framesPerHive: 10,
    },
    {
      code: 'horizontal',
      name: 'Лежак',
      frameWidthMm: 435,
      frameHeightMm: 300,
      superFrameHeightMm: null,
      framesPerHive: 20,
    },
  ],
  // Часть мест подбора пасеки: настоящий список длиннее, но правила те же.
  apiarySlots: [
    {
      code: 'hive',
      name: 'Улей',
      note: 'Один улей или корпус на каждую семью.',
      required: true,
    },
    {
      code: 'frame',
      name: 'Рамки гнезда',
      note: 'Полный комплект рамок на каждый улей.',
      required: true,
    },
    {
      code: 'smoker',
      name: 'Дымарь',
      note: 'Дым успокаивает пчёл при осмотре.',
      required: true,
    },
    {
      code: 'gloves',
      name: 'Перчатки',
      note: 'Новичку спокойнее работать в перчатках.',
      required: false,
    },
    {
      code: 'super',
      name: 'Магазин',
      note: 'Надставка для мёда на каждый улей.',
      required: false,
    },
  ],
};
export const product = {
  id: '22222222-2222-4222-8222-222222222222',
  slug: 'uley-dadan',
  status: 'active',
  revision: 1,
  brandId: null,
  apiarySlot: 'hive',
  categoryIds: [category],
  translations: {
    ru: {
      name: 'Улей Дадан 10 рамок',
      description: 'Корпус из дерева.\nДля рамок 435 × 300 мм.',
      seoTitle: 'Улей Дадан — каталог',
      seoDescription: 'Деревянный улей',
    },
    ro: {
      name: 'Stup Dadant 10 rame',
      description: 'Corp din lemn pentru rame 435 × 300 mm.',
      seoTitle: 'Stup Dadant — catalog',
      seoDescription: 'Stup din lemn',
    },
  },
  variants: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      sku: 'DADAN-10',
      name: '10 рамок',
      priceMinor: 125050,
      currency: 'MDL',
      active: true,
      attributes: { frames: '10' },
      hiveSystems: ['dadant'],
      packSize: 1,
    },
  ],
  images: [
    picture('55555555-5555-4555-8555-555555555551', '#f5b700'),
    picture('55555555-5555-4555-8555-555555555552', '#17150f'),
    picture('55555555-5555-4555-8555-555555555553', '#b42318'),
  ],
};
// Второй товар каталога: два варианта, поэтому в карточке открывается выбор.
export const hive = {
  ...product,
  id: '66666666-6666-4666-8666-666666666666',
  slug: 'uley-lezhak',
  translations: {
    ru: { ...product.translations.ru, name: 'Улей-лежак на 20 рамок' },
    ro: {
      ...product.translations.ro,
      name: 'Stup orizontal pentru 20 de rame',
    },
  },
  variants: [
    {
      ...product.variants[0],
      id: '77777777-7777-4777-8777-777777777771',
      sku: 'LEZHAK-RAW',
      name: 'Без окраски',
      priceMinor: 300000,
      hiveSystems: ['horizontal'],
    },
    {
      ...product.variants[0],
      id: '77777777-7777-4777-8777-777777777772',
      sku: 'LEZHAK-PNT',
      name: 'Окрашенный',
      priceMinor: 320000,
      hiveSystems: ['horizontal'],
    },
  ],
  images: [],
};
// Фасеты как у настоящего API: цены в банях, 24 корзины по логарифмической шкале.
export const facets = {
  categories: [{ id: category, count: 1 }],
  brands: [{ id: brand, count: 1 }],
  price: {
    min: 1700,
    max: 279000,
    histogram: [
      2, 1, 0, 1, 2, 0, 1, 1, 0, 2, 1, 0, 1, 0, 2, 1, 1, 0, 0, 1, 0, 0, 1, 1,
    ],
  },
};

// Подбор пасеки как у настоящего API (ADR 0015), на трёх обязательных местах и
// перчатках: улей из каталога, коробки рамок по 10 и дымарь. Магазина нет в наличии.
const kitParts = [
  {
    slot: 'hive',
    basis: 'colony',
    productId: product.id,
    slug: product.slug,
    productName: product.translations.ru.name,
    image: null,
    variantId: product.variants[0].id,
    sku: product.variants[0].sku,
    variantName: product.variants[0].name,
    packSize: 1,
    priceMinor: 125050,
  },
  {
    slot: 'frame',
    basis: 'frame',
    productId: '88888888-8888-4888-8888-888888888881',
    slug: 'ramka-dadan',
    productName: 'Рамка Дадан 435×300',
    image: null,
    variantId: '99999999-9999-4999-8999-999999999991',
    sku: 'FRAME-DAD-10',
    variantName: '10 штук',
    packSize: 10,
    priceMinor: 23000,
  },
  {
    slot: 'smoker',
    basis: 'apiary',
    productId: '88888888-8888-4888-8888-888888888882',
    slug: 'dymar',
    productName: 'Дымарь из нержавеющей стали',
    image: null,
    variantId: '99999999-9999-4999-8999-999999999992',
    sku: 'SMOKER-S',
    variantName: 'Малый',
    packSize: 1,
    priceMinor: 29000,
  },
  {
    slot: 'gloves',
    basis: 'apiary',
    productId: '88888888-8888-4888-8888-888888888883',
    slug: 'perchatki',
    productName: 'Перчатки пчеловода',
    image: null,
    variantId: '99999999-9999-4999-8999-999999999993',
    sku: 'GLOVES-M',
    variantName: 'M',
    packSize: 1,
    priceMinor: 18000,
  },
];
const required = new Set(['hive', 'frame', 'smoker']);
const lineFor = (part, colonies) => {
  const units =
    part.basis === 'frame'
      ? colonies * 12
      : part.basis === 'colony'
        ? colonies
        : 1;
  const quantity = Math.ceil(units / part.packSize);
  return { ...part, units, quantity, totalMinor: quantity * part.priceMinor };
};
const requiredCost = (colonies, owned) =>
  kitParts
    .filter((part) => required.has(part.slot) && !owned.includes(part.slot))
    .reduce((sum, part) => sum + lineFor(part, colonies).totalMinor, 0);
export function apiaryKit(params) {
  const budget = Number(params.get('budget'));
  const colonies = Number(params.get('colonies') ?? 1);
  const owned = (params.get('owned') ?? '').split(',').filter(Boolean);
  const lines = [];
  const skipped = [];
  let total = 0;
  for (const part of kitParts) {
    if (owned.includes(part.slot)) {
      skipped.push({ slot: part.slot, reason: 'owned' });
      continue;
    }
    const line = lineFor(part, colonies);
    if (!required.has(part.slot) && total + line.totalMinor > budget) {
      skipped.push({
        slot: part.slot,
        reason: 'budget',
        costMinor: line.totalMinor,
      });
      continue;
    }
    lines.push(line);
    total += line.totalMinor;
  }
  skipped.push({ slot: 'super', reason: 'unavailable' });
  const needed = requiredCost(colonies, owned);
  let maxColonies = null;
  if (needed > budget) {
    maxColonies = 0;
    for (let fewer = colonies - 1; fewer >= 1; fewer--)
      if (requiredCost(fewer, owned) <= budget) {
        maxColonies = fewer;
        break;
      }
  }
  return {
    hiveSystem: {
      code: 'dadant',
      name: params.get('locale') === 'ro' ? 'Dadant' : 'Дадан',
      framesPerHive: 12,
    },
    colonies,
    budgetMinor: budget,
    totalMinor: total,
    requiredMinor: needed,
    fits: needed <= budget,
    complete: true,
    shortfallMinor: Math.max(needed - budget, 0),
    maxColonies,
    lines,
    skipped,
  };
}
