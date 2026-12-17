import { createApiClient, type components } from '@bee/api-client';
export const api = createApiClient();
export type Product = components['schemas']['Product'];
export type Draft = components['schemas']['ProductDraft'];
export type Metadata = components['schemas']['Metadata'];
export type Session = components['schemas']['Session'];
export const emptyDraft = (): Draft => ({
  slug: '',
  status: 'draft',
  brandId: null,
  categoryIds: [],
  mediaIds: [],
  translations: {
    ru: { name: '', description: '', seoTitle: '', seoDescription: '' },
    ro: { name: '', description: '', seoTitle: '', seoDescription: '' },
  },
  variants: [
    { sku: '', name: 'Основной', priceMinor: 0, active: true, attributes: {} },
  ],
});
export function draftOf(product: Product): Draft {
  return {
    slug: product.slug,
    status: product.status,
    brandId: product.brandId,
    apiarySlot: product.apiarySlot ?? null,
    categoryIds: [...product.categoryIds],
    mediaIds: product.images.map((image) => image.id),
    translations: {
      ru: { ...product.translations.ru },
      ro: { ...product.translations.ro },
    },
    variants: product.variants.map(({ currency: _, ...variant }) => ({
      ...variant,
      attributes: { ...variant.attributes },
      hiveSystems: [...(variant.hiveSystems ?? [])],
    })),
  };
}
export function errorText(code?: string) {
  switch (code) {
    case 'AUTH_REQUIRED':
      return 'Сессия истекла. Войдите снова; введённые данные сохранены в форме.';
    case 'FORBIDDEN':
      return 'Недостаточно прав для этого действия.';
    case 'ORIGIN_REJECTED':
      // Чаще всего админку открыли по ссылке на предпросмотр Vercel, а не по основному адресу.
      return `Админка открыта с адреса ${location.host}, а API принимает вход только с основного адреса админки (ADMIN_ORIGIN). Откройте админку по основному адресу.`;
    case 'REVISION_CONFLICT':
      return 'Товар изменён другим сотрудником. Скопируйте нужные изменения и откройте актуальную версию.';
    case 'DUPLICATE_SLUG_OR_SKU':
      return 'Такой адрес товара или артикул уже существует.';
    case 'INVALID_REFERENCE':
      return 'Проверьте категории, бренд, атрибуты и изображения.';
    case 'RATE_LIMITED':
      return 'Слишком много попыток входа. Попробуйте через 15 минут.';
    case 'INVALID_CREDENTIALS':
      return 'Проверьте адрес почты и пароль.';
    case 'INVALID_IMAGE':
    case 'IMAGE_TOO_LARGE':
      return 'Нужен JPEG, PNG или WebP до 8 МБ и 40 мегапикселей.';
    case 'REFERENCE_CONFLICT':
      return 'Проверьте уникальность кода или адреса справочника.';
    case 'PROMO_CONFLICT':
      return 'Такой промокод уже есть, или дата «по» раньше даты «с».';
    case 'SALE_CONFLICT':
      return 'Дата «по» раньше даты «с», или то, на что действует акция, уже удалено.';
    case 'SALE_IN_USE':
      return 'По этой акции уже были заказы, удалить её нельзя. Её можно завершить.';
    case 'PROMO_IN_USE':
      return 'По этому промокоду уже были заказы, удалить его нельзя. Его можно остановить.';
    case 'NOT_ENOUGH_POINTS':
      return 'У покупателя меньше баллов, чем вы хотите списать.';
    case 'REFERENCE_IN_USE':
      return 'Удалить нельзя: товары ещё используют эту запись. Сначала уберите её из товаров.';
    case 'WAREHOUSE_CONFLICT':
      return 'Такой код склада уже занят. Проверьте список и выберите другой код.';
    case 'INVENTORY_NOT_AVAILABLE':
      return 'Для этого варианта недостаточно свободного остатка.';
    case 'BELOW_RESERVED':
      return 'Нельзя уменьшить остаток ниже количества, зарезервированного для заказов.';
    case 'IDEMPOTENCY_CONFLICT':
      return 'Ключ запроса уже использован для другой корректировки. Обновите страницу и повторите действие.';
    case 'ORDER_STATUS_CHANGED':
      return 'Заказ уже изменил другой сотрудник. Показано актуальное состояние — проверьте его перед следующим шагом.';
    case 'INVALID_TRANSITION':
      return 'Этот шаг недоступен для текущего статуса заказа.';
    case 'PAYMENT_NOT_PAID':
      return 'Покупатель ещё не оплатил заказ онлайн. Подтвердить его можно после оплаты.';
    case 'INVALID_DELIVERY_PRICE':
      return 'Цену доставки указывают при подтверждении заказа курьером или почтой.';
    case 'INVALID_TRACKING_NUMBER':
      return 'Трек-номер — до 64 символов, указывается при отправке.';
    default:
      return 'Не удалось завершить действие. Проверьте данные и подключение. Перед повторной записью обновите список.';
  }
}
