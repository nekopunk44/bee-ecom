import type { components } from '@bee/api-client';
import type { Locale } from '../i18n';

export type ApiaryKit = components['schemas']['ApiaryKit'];
export type KitLine = components['schemas']['ApiaryKitLine'];
export type KitSkip = components['schemas']['ApiaryKitSkip'];

/** Границы те же, что у API: до миллиона лей и до пятидесяти семей. */
export const limits = { budget: 1000000, colonies: 50 };
export const defaults = { budget: 15000, colonies: 2 };

type Forms = { one: string; few: string; many: string };
const rules = new Map<Locale, Intl.PluralRules>();
/** «2 семьи», «5 семей», «21 семья»; по-румынски «20 de familii». */
export function count(locale: Locale, n: number, forms: Forms) {
  let rule = rules.get(locale);
  if (!rule) rules.set(locale, (rule = new Intl.PluralRules(locale)));
  const form = rule.select(n);
  return `${n} ${form === 'one' ? forms.one : form === 'few' ? forms.few : forms.many}`;
}

export const words = {
  ru: {
    colonies: { one: 'семья', few: 'семьи', many: 'семей' },
    coloniesFor: { one: 'семью', few: 'семьи', many: 'семей' },
    frames: { one: 'рамка', few: 'рамки', many: 'рамок' },
    pieces: { one: 'штука', few: 'штуки', many: 'штук' },
    packs: { one: 'упаковка', few: 'упаковки', many: 'упаковок' },
  },
  ro: {
    colonies: { one: 'familie', few: 'familii', many: 'de familii' },
    coloniesFor: { one: 'familie', few: 'familii', many: 'de familii' },
    frames: { one: 'ramă', few: 'rame', many: 'de rame' },
    pieces: { one: 'bucată', few: 'bucăți', many: 'de bucăți' },
    packs: { one: 'pachet', few: 'pachete', many: 'de pachete' },
  },
} satisfies Record<Locale, Record<string, Forms>>;

export const kitText = {
  ru: {
    title: 'Подбор пасеки',
    intro:
      'Укажите бюджет, систему улья и число семей. Соберём набор из каталога и объясним каждую позицию.',
    budget: 'Бюджет, лей',
    hive: 'Система улья',
    frame: 'рамка',
    colonies: 'Сколько семей',
    owned: 'Что уже есть',
    ownedHint: 'Отмеченное не войдёт в набор.',
    submit: 'Подобрать',
    required: 'Без этого не обойтись',
    optional: 'Если хватит бюджета',
    skipped: 'Не вошло в набор',
    kitFor: 'Набор на',
    total: 'Итого',
    of: 'из',
    left: 'Остаётся',
    fits: 'Всё обязательное укладывается в бюджет.',
    short: 'На обязательное не хватает',
    fewer: 'На этот бюджет хватит на',
    recount: 'Пересчитать',
    none: 'Бюджета не хватает даже на одну семью. Увеличьте его или отметьте то, что уже есть.',
    incomplete:
      'Части обязательного сейчас нет в наличии: набор неполный, загляните позже.',
    perHive: 'на улей',
    perApiary: 'На всю пасеку',
    inPacks: 'по',
    owned_: 'уже есть',
    budget_: 'не хватило бюджета, стоит',
    unavailable: 'нет подходящего товара в наличии',
    no_supers: 'у этой системы нет магазинов',
    needs: 'только вместе с позицией',
    empty: 'Подходящих товаров не нашлось.',
    unavailableApi:
      'Подбор временно недоступен. Попробуйте обновить страницу позже.',
    fromCatalog: 'Самый дешёвый подходящий товар в наличии',
  },
  ro: {
    title: 'Configurator de stupină',
    intro:
      'Indică bugetul, tipul stupului și numărul de familii. Alcătuim setul din catalog și explicăm fiecare poziție.',
    budget: 'Buget, lei',
    hive: 'Tipul stupului',
    frame: 'rama',
    colonies: 'Câte familii',
    owned: 'Ce ai deja',
    ownedHint: 'Ce bifezi nu intră în set.',
    submit: 'Alcătuiește setul',
    required: 'De neînlocuit',
    optional: 'Dacă ajunge bugetul',
    skipped: 'Nu a intrat în set',
    kitFor: 'Set pentru',
    total: 'Total',
    of: 'din',
    left: 'Rămân',
    fits: 'Tot ce e obligatoriu încape în buget.',
    short: 'Pentru cele obligatorii lipsesc',
    fewer: 'Bugetul ajunge pentru',
    recount: 'Recalculează',
    none: 'Bugetul nu ajunge nici pentru o familie. Mărește-l sau bifează ce ai deja.',
    incomplete:
      'O parte din cele obligatorii lipsesc din stoc: setul e incomplet, revino mai târziu.',
    perHive: 'pe stup',
    perApiary: 'Pentru toată stupina',
    inPacks: 'câte',
    owned_: 'ai deja',
    budget_: 'nu a ajuns bugetul, costă',
    unavailable: 'nu e în stoc un produs potrivit',
    no_supers: 'acest stup nu are magazine',
    needs: 'doar împreună cu',
    empty: 'Nu am găsit produse potrivite.',
    unavailableApi:
      'Configuratorul nu este disponibil momentan. Reîncearcă mai târziu.',
    fromCatalog: 'Cel mai ieftin produs potrivit din stoc',
  },
} as const;

/**
 * Откуда взялось количество: «12 рамок на улей × 2 семьи = 24 штуки, 3 упаковки по
 * 10». Покупатель видит расчёт, а не одно число.
 */
export function explain(locale: Locale, kit: ApiaryKit, line: KitLine) {
  const t = kitText[locale];
  const w = words[locale];
  const colonies = count(locale, kit.colonies, w.colonies);
  const units =
    line.basis === 'frame'
      ? `${count(locale, kit.hiveSystem.framesPerHive, w.frames)} ${t.perHive} × ${colonies} = ${count(locale, line.units, w.pieces)}`
      : line.basis === 'colony'
        ? `${colonies}: ${count(locale, line.units, w.pieces)}`
        : `${t.perApiary}: ${count(locale, line.units, w.pieces)}`;
  return line.packSize > 1
    ? `${units}, ${count(locale, line.quantity, w.packs)} ${t.inPacks} ${line.packSize}`
    : units;
}

/** Параметры формы из адреса: всё, что вне границ, заменяется значением по умолчанию. */
export function readForm(
  params: URLSearchParams,
  systems: string[],
  slots: string[],
) {
  const integer = (value: string | null, max: number, fallback: number) => {
    const number = Number(value);
    return value && Number.isInteger(number) && number >= 1 && number <= max
      ? number
      : fallback;
  };
  const hive = params.get('hive') ?? '';
  return {
    submitted: params.has('budget'),
    budget: integer(params.get('budget'), limits.budget, defaults.budget),
    colonies: integer(
      params.get('colonies'),
      limits.colonies,
      defaults.colonies,
    ),
    hive: systems.includes(hive) ? hive : (systems[0] ?? ''),
    owned: [...new Set(params.getAll('owned'))].filter((code) =>
      slots.includes(code),
    ),
  };
}

/** Адрес того же подбора с другим числом семей: ссылка «пересчитать». */
export function withColonies(url: URL, colonies: number) {
  const next = new URL(url);
  next.searchParams.set('colonies', String(colonies));
  return `${next.pathname}${next.search}`;
}
