import { createApiClient, type components } from '@bee/api-client';

export type Product = components['schemas']['Product'];
export type Metadata = components['schemas']['Metadata'];
export const catalogApi = () =>
  createApiClient(process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:8080');
export const money = (minor: number, locale: string) =>
  new Intl.NumberFormat(locale === 'ro' ? 'ro-MD' : 'ru-MD', {
    style: 'currency',
    currency: 'MDL',
  }).format(minor / 100);
type Variant = Product['variants'][number];
/** Сколько покупатель платит за вариант: цена со скидкой акции, если акция идёт. */
export const payMinor = (variant: Variant) =>
  variant.sale?.priceMinor ?? variant.priceMinor;
/**
 * Цена товара на карточке: самый дешёвый вариант с учётом акций, его старая цена
 * (если акция велит её показывать) и самая большая скидка среди вариантов.
 */
export function cardPrice(variants: Variant[]) {
  const pays = variants.map(payMinor);
  const price = Math.min(...pays);
  const cheapest = variants.find((v) => payMinor(v) === price);
  return {
    price,
    several: new Set(pays).size > 1,
    old: cheapest?.sale?.showOldPrice ? cheapest.priceMinor : null,
    percent: Math.max(0, ...variants.map((v) => v.sale?.percent ?? 0)),
  };
}
export const catalogText = {
  ru: {
    title: 'Оборудование для вашей пасеки',
    catalog: 'Каталог',
    category: 'Категория',
    brand: 'Бренд',
    sort: 'Сортировка',
    refine: 'Фильтры и сортировка',
    newest: 'Сначала новые',
    price_asc: 'Цена по возрастанию',
    price_desc: 'Цена по убыванию',
    name: 'По названию',
    apply: 'Показать товары',
    clear: 'Сбросить',
    clearAll: 'Сбросить всё',
    filters: 'Фильтры',
    priceRange: 'Цена',
    hive: 'Система улья',
    compatibility: 'Подходит к ульям',
    fitsAny: 'К любому улью: товар не зависит от системы и размера рамки.',
    fits: 'подходит',
    notFits: 'не подходит',
    frame: 'рамка',
    superFrame: 'магазин',
    onlyIn: 'только',
    upTo: 'до',
    activeFilters: 'Выбранные фильтры',
    remove: 'Убрать фильтр',
    lower: 'Нижняя граница цены',
    upper: 'Верхняя граница цены',
    countZero: 'Ничего не найдено',
    countOne: 'Показать {n} товар',
    countFew: 'Показать {n} товара',
    countMany: 'Показать {n} товаров',
    countOther: 'Показать {n} товара',
    favorite: 'В избранное',
    unfavorite: 'Убрать из избранного',
    favorites: 'Избранное',
    favoritesEmpty: 'Здесь появятся товары, которые вы отметите сердечком.',
    openCatalog: 'Открыть каталог',
    addToCart: 'В корзину',
    chooseVariant: 'Выберите вариант',
    addFailed: 'Не удалось добавить. Попробуйте ещё раз.',
    cartLimit: 'В корзине уже 100 штук этого товара.',
    photo: 'Фото',
    photoCredits: 'Авторы фото',
    photoCreditsIntro:
      'Фото демонстрационных товаров взяты из Wikimedia Commons и используются по свободным лицензиям. Ниже авторы и лицензии.',
    source: 'Источник',
    empty: 'Товары не найдены. Попробуйте изменить условия поиска.',
    unavailable:
      'Каталог временно недоступен. Попробуйте обновить страницу позже.',
    previous: 'Назад',
    next: 'Далее',
    from: 'от',
    found: 'Найдено товаров',
    min: 'Цена от, MDL',
    max: 'Цена до, MDL',
    description: 'Описание',
    specs: 'Характеристики',
    sku: 'Артикул',
    price: 'Цена',
    noImage: 'Фото готовится',
    orderNotice:
      'Положите товар в корзину и оформите заказ: курьер, самовывоз или почта, оплата при получении.',
    back: 'Вернуться в каталог',
    missing: 'Товар не найден',
  },
  ro: {
    title: 'Echipamente pentru stupina ta',
    catalog: 'Catalog',
    category: 'Categorie',
    brand: 'Marcă',
    sort: 'Sortare',
    refine: 'Filtre și sortare',
    newest: 'Cele mai noi',
    price_asc: 'Preț crescător',
    price_desc: 'Preț descrescător',
    name: 'După denumire',
    apply: 'Arată produsele',
    clear: 'Resetează',
    clearAll: 'Resetează tot',
    filters: 'Filtre',
    priceRange: 'Preț',
    hive: 'Tipul stupului',
    compatibility: 'Se potrivește stupilor',
    fitsAny:
      'Pentru orice stup: produsul nu depinde de sistem și de mărimea ramei.',
    fits: 'se potrivește',
    notFits: 'nu se potrivește',
    frame: 'rama',
    superFrame: 'magazin',
    onlyIn: 'doar',
    upTo: 'până la',
    activeFilters: 'Filtre alese',
    remove: 'Elimină filtrul',
    lower: 'Limita de jos a prețului',
    upper: 'Limita de sus a prețului',
    countZero: 'Nimic găsit',
    countOne: 'Arată {n} produs',
    countFew: 'Arată {n} produse',
    countMany: 'Arată {n} de produse',
    countOther: 'Arată {n} de produse',
    favorite: 'Adaugă la favorite',
    unfavorite: 'Elimină din favorite',
    favorites: 'Favorite',
    favoritesEmpty: 'Aici vor apărea produsele pe care le marchezi cu inimă.',
    openCatalog: 'Deschide catalogul',
    addToCart: 'Adaugă în coș',
    chooseVariant: 'Alege varianta',
    addFailed: 'Adăugarea a eșuat. Încearcă din nou.',
    cartLimit: 'Coșul conține deja 100 de bucăți din acest produs.',
    photo: 'Foto',
    photoCredits: 'Autorii fotografiilor',
    photoCreditsIntro:
      'Fotografiile produselor demonstrative sunt preluate de pe Wikimedia Commons și folosite sub licențe libere. Mai jos sunt autorii și licențele.',
    source: 'Sursa',
    empty: 'Nu am găsit produse. Încearcă alte filtre.',
    unavailable:
      'Catalogul nu este disponibil momentan. Reîncearcă mai târziu.',
    previous: 'Înapoi',
    next: 'Înainte',
    from: 'de la',
    found: 'Produse găsite',
    min: 'Preț de la, MDL',
    max: 'Preț până la, MDL',
    description: 'Descriere',
    specs: 'Caracteristici',
    sku: 'Cod produs',
    price: 'Preț',
    noImage: 'Fotografie în pregătire',
    orderNotice:
      'Adaugă produsul în coș și plasează comanda: curier, ridicare sau poștă, plata la primire.',
    back: 'Înapoi la catalog',
    missing: 'Produsul nu a fost găsit',
  },
} as const;
