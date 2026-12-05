<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import type { components } from '@bee/api-client';
  import { api, errorText } from '../lib/catalog';
  import Icon from './Icon.svelte';
  import Pager from './Pager.svelte';
  /*
   * Заказы: слева очередь, справа выбранный заказ — обработка без лишних переходов.
   * Путь заказа сотами, под ним графитовая карточка «что дальше» с одной кнопкой.
   * На телефоне список и заказ — два отдельных экрана.
   */
  type Summary = components['schemas']['AdminOrderSummary'];
  type Order = components['schemas']['Order'];
  type Status = Order['status'];
  type Payment = NonNullable<Order['payment']>;
  type Change = components['schemas']['OrderStatusChange'];
  type Tab = '' | 'new' | 'active' | 'closed';
  let {
    permissions,
    onExpired,
    onChanged,
    tools,
  }: {
    permissions: string[];
    onExpired: () => void;
    onChanged?: () => void;
    tools?: Snippet;
  } = $props();

  const pageSize = 20;
  const tabs: [Tab, string][] = [
    ['', 'Все'],
    ['new', 'Новые'],
    ['active', 'В работе'],
    ['closed', 'Закрытые'],
  ];
  const statusLabel: Record<Status, string> = {
    new: 'Новый',
    confirmed: 'Подтверждён',
    ready: 'Собран',
    shipped: 'Отправлен',
    completed: 'Выполнен',
    cancelled: 'Отменён',
  };
  const methodLabel: Record<Order['deliveryMethod'], string> = {
    courier: 'Курьер',
    pickup: 'Самовывоз',
    post: 'Почта',
  };
  const money = new Intl.NumberFormat('ru-MD', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const whole = new Intl.NumberFormat('ru-MD', { maximumFractionDigits: 0 });
  const time = new Intl.DateTimeFormat('ru-MD', {
    hour: '2-digit',
    minute: '2-digit',
  });
  const day = new Intl.DateTimeFormat('ru-MD', {
    day: 'numeric',
    month: 'long',
  });
  const lei = (minor: number) => `${money.format(minor / 100)} L`;
  const short = (minor: number) => `${whole.format(minor / 100)} L`;
  const paymentNote: Record<Payment['status'], string> = {
    pending: 'ждёт онлайн-оплаты',
    paid: 'оплачен онлайн',
    failed: 'онлайн-оплата не прошла',
    expired: 'онлайн-оплата не поступила',
    refunded: 'онлайн-оплата возвращена',
  };

  let orders = $state<Summary[]>([]);
  let fresh = $state(0);
  let total = $state(0);
  let tab = $state<Tab>('');
  let query = $state('');
  let page = $state(1);
  let loading = $state(false);
  let error = $state('');
  let notice = $state('');
  let order = $state<Order | null>(null);
  let busy = $state(false);
  let confirmingCancel = $state(false);
  let price = $state('');
  let tracking = $state('');
  // Отметки в списке дел шага — подсказка для себя, на сервер не уходят.
  let marks = $state<Record<string, boolean>>({});
  const canManage = $derived(permissions.includes('orders.manage'));
  const pages = $derived(Math.max(1, Math.ceil(total / pageSize)));
  const wide = () => matchMedia('(min-width: 64rem)').matches;

  async function load() {
    loading = true;
    error = '';
    try {
      const result = await api.GET('/api/v1/admin/orders', {
        params: {
          query: {
            ...(tab ? { status: tab } : {}),
            ...(query.trim() ? { q: query.trim() } : {}),
            limit: pageSize,
            offset: (page - 1) * pageSize,
          },
        },
        signal: AbortSignal.timeout(10000),
      });
      if (result.response.status === 401) {
        onExpired();
        return;
      }
      if (result.error) {
        error = errorText(result.error.error.code);
        return;
      }
      orders = result.data.items;
      total = result.data.total;
      fresh = result.data.counts.new;
      // На широком экране справа сразу открыт первый заказ очереди.
      if (!order && orders[0] && wide()) await open(orders[0].id);
    } catch {
      error = errorText();
    } finally {
      loading = false;
    }
  }

  function prepare(next: Order) {
    if (order?.id !== next.id || order.status !== next.status) marks = {};
    order = next;
    confirmingCancel = false;
    price =
      next.deliveryPriceMinor === null
        ? ''
        : String(next.deliveryPriceMinor / 100).replace('.', ',');
    tracking = next.trackingNumber ?? '';
  }

  // keepMessage: после конфликта перезагружаем заказ, но объяснение оставляем на экране.
  async function open(id: string, keepMessage = false) {
    busy = true;
    if (!keepMessage) {
      error = '';
      notice = '';
    }
    try {
      const result = await api.GET('/api/v1/admin/orders/{orderId}', {
        params: { path: { orderId: id } },
        signal: AbortSignal.timeout(10000),
      });
      if (result.response.status === 401) {
        onExpired();
        return;
      }
      if (result.error) {
        error = errorText(result.error.error.code);
        return;
      }
      prepare(result.data);
      if (!wide()) window.scrollTo({ top: 0 });
    } catch {
      error = errorText();
    } finally {
      busy = false;
    }
  }

  // «45», «45,50» или «45.5» лея → 4550 банов; пустое поле — цену не трогаем.
  function priceMinor(): number | null | undefined {
    const text = price.trim().replace(',', '.');
    if (!text) return undefined;
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(text)) return null;
    return Math.round(Number(text) * 100);
  }

  async function move(to: Change['to']) {
    if (!order) return;
    const change: Change = { from: order.status, to };
    if (to === 'confirmed' && order.deliveryMethod !== 'pickup') {
      const minor = priceMinor();
      if (minor === null) {
        error = 'Цена доставки — число в леях, например 45 или 45,50.';
        return;
      }
      if (minor !== undefined) change.deliveryPriceMinor = minor;
    }
    if (to === 'shipped' && tracking.trim())
      change.trackingNumber = tracking.trim();
    busy = true;
    error = '';
    notice = '';
    try {
      const result = await api.POST('/api/v1/admin/orders/{orderId}/status', {
        params: { path: { orderId: order.id } },
        body: change,
        signal: AbortSignal.timeout(10000),
      });
      if (result.response.status === 401) {
        onExpired();
        return;
      }
      if (result.error) {
        error = errorText(result.error.error.code);
        // Кто-то успел изменить заказ: показываем актуальное состояние.
        if (result.error.error.code === 'ORDER_STATUS_CHANGED')
          await open(order.id, true);
        return;
      }
      prepare(result.data);
      notice = `Заказ ${result.data.number}: ${statusLabel[result.data.status].toLowerCase()}.`;
      onChanged?.();
      await load();
    } catch {
      error = errorText();
    } finally {
      busy = false;
    }
  }

  function choose(next: Tab) {
    tab = next;
    page = 1;
    void load();
  }

  /** «Сегодня, 24 ноября», «Вчера, 23 ноября» или просто «18 ноября». */
  function dayLabel(iso: string) {
    const date = new Date(iso);
    const today = new Date();
    const key = (d: Date) => d.toDateString();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    if (key(date) === key(today)) return `Сегодня, ${day.format(date)}`;
    if (key(date) === key(yesterday)) return `Вчера, ${day.format(date)}`;
    return day.format(date);
  }
  const groups = $derived.by(() => {
    const result: { label: string; items: Summary[] }[] = [];
    for (const item of orders) {
      const label = dayLabel(item.createdAt);
      if (result.at(-1)?.label === label) result.at(-1)!.items.push(item);
      else result.push({ label, items: [item] });
    }
    return result;
  });

  /** Путь заказа: самовывоз выдают со склада, остальное отправляют. */
  const path = $derived.by((): Status[] =>
    order?.deliveryMethod === 'pickup'
      ? ['new', 'confirmed', 'ready', 'completed']
      : ['new', 'confirmed', 'ready', 'shipped', 'completed'],
  );
  const stepIndex = $derived(order ? path.indexOf(order.status) : -1);
  const pathLabel = (status: Status) =>
    status === 'completed' && order?.deliveryMethod === 'pickup'
      ? 'Выдан'
      : statusLabel[status];

  // Онлайн-заказ подтверждают только после оплаты, отменить его можно и раньше.
  const unpaid = $derived(
    order?.status === 'new' &&
      (order.payment?.status === 'pending' ||
        order.payment?.status === 'failed'),
  );

  type Task = { kind: 'todo' | 'done' | 'info'; text: string };
  /** Что сделать на текущем шаге: заголовок, список дел и кнопка перехода. */
  const next = $derived.by(() => {
    if (!order) return null;
    const o = order;
    const where = [o.postalCode, o.locality, o.address]
      .filter(Boolean)
      .join(', ');
    const items = o.items.map((line): Task => ({
      kind: 'todo',
      text: `${line.name}, ${line.variantName}, ${line.quantity} шт`,
    }));
    const total =
      o.totalMinor ??
      o.itemsTotalMinor - o.discountMinor - o.bonusMinor - o.promoMinor;
    const p = o.payment;
    const online: Task[] =
      p?.status === 'paid'
        ? [{ kind: 'done', text: `Оплачено онлайн ${lei(p.amountMinor)}` }]
        : [];
    // Что покупатель платит при получении: всё, ничего или только доставку.
    const due = !p
      ? total
      : p.status === 'paid' && !p.coversDelivery
        ? (o.deliveryPriceMinor ?? 0)
        : 0;
    const dueText = p ? `за доставку ${lei(due)}` : lei(due);
    switch (o.status) {
      case 'new':
        if (p && unpaid) {
          const until = time.format(new Date(p.expiresAt));
          return {
            title: 'Дождитесь оплаты',
            action: 'Подтвердить',
            to: 'confirmed' as const,
            tasks: [
              {
                kind: 'info',
                text:
                  p.status === 'failed'
                    ? `Оплата не прошла, покупатель может повторить до ${until}`
                    : `Покупатель платит онлайн ${lei(p.amountMinor)} до ${until}`,
              },
              {
                kind: 'info',
                text: 'Если не оплатит вовремя, заказ отменится сам',
              },
            ] as Task[],
          };
        }
        return {
          title: 'Подтвердите заказ',
          action: 'Подтвердить',
          to: 'confirmed' as const,
          tasks: [
            ...online,
            { kind: 'todo', text: `Позвонить покупателю: ${o.phone}` },
            ...(o.comment
              ? [{ kind: 'todo', text: `Учесть пожелание: «${o.comment}»` }]
              : []),
            ...(o.deliveryMethod === 'pickup'
              ? []
              : [{ kind: 'todo', text: 'Назвать цену доставки' }]),
          ] as Task[],
        };
      case 'confirmed':
        return {
          title: 'Соберите заказ',
          action: 'Заказ собран',
          to: 'ready' as const,
          tasks: [
            ...(o.warehouse
              ? [{ kind: 'info', text: `Склад: ${o.warehouse.name}` }]
              : []),
            ...items,
          ] as Task[],
        };
      case 'ready':
        return o.deliveryMethod === 'pickup'
          ? {
              title: 'Выдайте заказ',
              action: 'Выдан покупателю',
              to: 'completed' as const,
              tasks: [
                ...(o.warehouse
                  ? [{ kind: 'info', text: `Склад: ${o.warehouse.name}` }]
                  : []),
                ...(due > 0
                  ? [{ kind: 'todo', text: `Получить оплату ${dueText}` }]
                  : online),
              ] as Task[],
            }
          : {
              title:
                o.deliveryMethod === 'post'
                  ? 'Отправьте почтой'
                  : 'Передайте курьеру',
              action: 'Заказ отправлен',
              to: 'shipped' as const,
              tasks: [
                ...(where ? [{ kind: 'info', text: where }] : []),
                ...(o.comment
                  ? [
                      {
                        kind: 'todo',
                        text: `Передать пожелание: «${o.comment}»`,
                      },
                    ]
                  : []),
              ] as Task[],
            };
      case 'shipped':
        return {
          title: due > 0 ? 'Дождитесь оплаты' : 'Дождитесь получения',
          action: 'Завершить',
          to: 'completed' as const,
          tasks: [
            ...(o.trackingNumber
              ? [{ kind: 'info', text: `Трек-номер: ${o.trackingNumber}` }]
              : []),
            ...online,
            due > 0
              ? {
                  kind: 'todo',
                  text: `Покупатель оплатил ${dueText} при получении`,
                }
              : { kind: 'todo', text: 'Покупатель получил заказ' },
          ] as Task[],
        };
      case 'completed':
        return {
          title: 'Заказ выполнен',
          action: '',
          to: null,
          tasks: [
            ...online,
            ...(due > 0
              ? [{ kind: 'done', text: `Оплата ${dueText} получена` }]
              : []),
          ] as Task[],
        };
      default:
        return {
          title: 'Заказ отменён',
          action: '',
          to: null,
          tasks: [
            {
              kind: 'info',
              text: 'Отложенный товар вернулся в свободный остаток',
            },
            ...(p?.status === 'refunded'
              ? [
                  {
                    kind: 'info',
                    text: `Оплата ${lei(p.amountMinor)} возвращена покупателю`,
                  },
                ]
              : p?.status === 'expired'
                ? [{ kind: 'info', text: 'Онлайн-оплата не поступила' }]
                : []),
          ] as Task[],
        };
    }
  });
  const stepCount = $derived(path.length - 1);
  const freshWord = $derived(
    fresh % 10 === 1 && fresh % 100 !== 11
      ? 'новый заказ'
      : [2, 3, 4].includes(fresh % 10) && ![12, 13, 14].includes(fresh % 100)
        ? 'новых заказа'
        : 'новых заказов',
  );

  // Пока открыт заказ на телефоне, нижнее меню уступает место кнопке шага.
  $effect(() => {
    if (!order) return;
    document.documentElement.toggleAttribute('data-order-open', true);
    return () => document.documentElement.removeAttribute('data-order-open');
  });

  onMount(() => void load());
</script>

<header class="head" class:hidden-phone={order}>
  <h1 id="orders-heading">Заказы</h1>
  <form
    class="search"
    role="search"
    onsubmit={(event) => {
      event.preventDefault();
      page = 1;
      void load();
    }}
  >
    <Icon name="search" size={18} />
    <input
      bind:value={query}
      type="search"
      maxlength="120"
      placeholder="Номер, имя или телефон"
      aria-label="Поиск заказа"
    />
  </form>
  {@render tools?.()}
</header>

{#if error && !order}<p role="alert" class="message error">{error}</p>{/if}
{#if notice && !order}<p role="status" class="message">{notice}</p>{/if}

<div class="queue" class:showing={order}>
  <section class="list" aria-labelledby="orders-heading" aria-busy={loading}>
    {#if fresh > 0 && tab !== 'new'}
      <!-- На телефоне о новых заказах говорит медовая полоса над списком. -->
      <button class="new-strip" type="button" onclick={() => choose('new')}>
        <span class="strip-hex" aria-hidden="true">
          <svg class="pulse" viewBox="0 0 30 34"
            ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"></polygon></svg
          >
          <svg viewBox="0 0 30 34"
            ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"></polygon></svg
          >
          <b>{fresh}</b>
        </span>
        <span class="strip-text">
          <strong>{fresh} {freshWord}</strong>
          <small>Ждут подтверждения</small>
        </span>
        <Icon name="arrow" size={20} />
      </button>
    {/if}
    <div class="tabs-wrap">
      <div class="tabs" role="group" aria-label="Статус заказа">
        {#each tabs as [value, label] (value)}
          <button
            type="button"
            aria-pressed={tab === value}
            class:fresh={value === 'new'}
            onclick={() => choose(value)}
            disabled={loading}
            >{#if value === 'new'}<span class="dot" aria-hidden="true"
              ></span>{/if}{label}</button
          >
        {/each}
      </div>
    </div>
    {#each groups as group (group.label)}
      <p class="day">{group.label}</p>
      <ul>
        {#each group.items as item (item.id)}
          <li>
            <button
              class="row"
              type="button"
              aria-current={order?.id === item.id ? 'true' : undefined}
              aria-label="Заказ {item.number}, {item.recipientName}"
              onclick={() => open(item.id)}
              disabled={busy && order?.id !== item.id}
            >
              <span class="way" aria-hidden="true"
                ><Icon name={item.deliveryMethod} size={20} /></span
              >
              <span class="who">
                <span class="line"
                  ><strong>{item.number}</strong><small
                    >{time.format(new Date(item.createdAt))}</small
                  >{#if item.paymentStatus === 'paid'}<small class="online"
                      >оплачен онлайн</small
                    >{:else if item.status === 'new' && (item.paymentStatus === 'pending' || item.paymentStatus === 'failed')}<small
                      class="online">ждёт оплаты</small
                    >{/if}</span
                >
                <span class="name"
                  >{item.recipientName}, {methodLabel[
                    item.deliveryMethod
                  ].toLowerCase()}</span
                >
              </span>
              <span class="end">
                <b
                  >{short(
                    item.totalMinor ??
                      item.itemsTotalMinor - item.discountMinor,
                  )}</b
                >
                <span class="pill {item.status}"
                  >{statusLabel[item.status]}</span
                >
              </span>
            </button>
          </li>
        {/each}
      </ul>
    {/each}
    {#if !orders.length && !loading}<p class="empty">
        Заказов с таким статусом или по такому запросу нет.
      </p>{/if}
    {#if pages > 1}
      <footer>
        <Pager
          {page}
          {pages}
          onPage={(value) => {
            page = value;
            void load();
          }}
        />
      </footer>
    {/if}
  </section>

  {#if order}
    <article class="detail" aria-labelledby="order-title">
      <div class="detail-head">
        <button
          class="back"
          type="button"
          aria-label="Назад к заказам"
          onclick={() => (order = null)}><Icon name="arrow" size={20} /></button
        >
        <div class="title">
          <h2 id="order-title">{order.number}</h2>
          <span
            >Оформлен {dayLabel(order.createdAt).toLowerCase()} в {time.format(
              new Date(order.createdAt),
            )}, {order.payment
              ? paymentNote[order.payment.status]
              : 'оплата при получении'}</span
          >
        </div>
        <span class="pill big {order.status}">{statusLabel[order.status]}</span>
      </div>

      {#if error}<p role="alert" class="message error">{error}</p>{/if}
      {#if notice}<p role="status" class="message">{notice}</p>{/if}

      {#if order.status !== 'cancelled'}
        <ol class="path" aria-label="Путь заказа">
          {#each path as status, index (status)}
            <li
              class:done={index < stepIndex}
              class:now={index === stepIndex}
              aria-current={index === stepIndex ? 'step' : undefined}
            >
              <svg viewBox="0 0 30 34" aria-hidden="true"
                ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"
                ></polygon><path class="tick" d="M9.5 17.5l3.8 3.8 7.2-7.6"
                ></path><circle cx="15" cy="17" r="3.2"></circle></svg
              >
              <span>{pathLabel(status)}</span>
            </li>
          {/each}
        </ol>
      {/if}

      {#if next}
        <section class="next" aria-labelledby="next-title">
          <div class="next-main">
            <svg class="next-hex" viewBox="0 0 30 34" aria-hidden="true"
              ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"></polygon><text
                x="15"
                y="21.5"
                text-anchor="middle">{next.to ? stepIndex + 1 : '✓'}</text
              ></svg
            >
            <div class="next-body">
              <span class="step-of"
                >{next.to
                  ? `Шаг ${stepIndex + 1} из ${stepCount}`
                  : 'Готово'}</span
              >
              <h3 id="next-title">{next.title}</h3>
              <ul class="tasks">
                {#each next.tasks as task, index (task.text)}
                  {@const key = `${order.status}-${index}`}
                  {@const on =
                    task.kind === 'done' ||
                    (task.kind === 'todo' && Boolean(marks[key]))}
                  <li>
                    {#if task.kind === 'todo'}
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        class:on
                        onclick={() => (marks[key] = !marks[key])}
                        ><span class="box" aria-hidden="true"
                          ><Icon name="check" size={12} /></span
                        ><span class="task-text">{task.text}</span></button
                      >
                    {:else}
                      <span class="fact {task.kind}"
                        ><span class="box" aria-hidden="true"
                          ><Icon name="check" size={12} /></span
                        >{task.text}</span
                      >
                    {/if}
                  </li>
                {/each}
              </ul>
              {#if canManage && order.status === 'new' && !unpaid && order.deliveryMethod !== 'pickup'}
                <label class="dark-field"
                  >Цена доставки, леев<input
                    bind:value={price}
                    inputmode="decimal"
                    placeholder="Не указана"
                  /></label
                >
              {/if}
              {#if canManage && order.status === 'ready' && order.deliveryMethod !== 'pickup'}
                <label class="dark-field"
                  >Трек-номер, если есть<input
                    bind:value={tracking}
                    maxlength="64"
                  /></label
                >
              {/if}
            </div>
          </div>
          {#if canManage && next.to}
            <div class="next-actions">
              <button
                class="advance"
                type="button"
                disabled={busy || unpaid}
                onclick={() => next.to && move(next.to)}
                >{next.action}<Icon name="next" size={18} /></button
              >
              {#if unpaid}<p class="wait">
                  Подтвердить можно после оплаты
                </p>{/if}
              {#if ['new', 'confirmed', 'ready'].includes(order.status)}
                {#if confirmingCancel}
                  <p class="warning">
                    Отменить заказ? Отложенный товар вернётся в свободный
                    остаток{order.payment?.status === 'paid'
                      ? ', а деньги покупателю'
                      : ''}.
                  </p>
                  <div class="cancel-row">
                    <button
                      class="cancel-yes"
                      type="button"
                      onclick={() => move('cancelled')}
                      disabled={busy}>Да, отменить</button
                    >
                    <button
                      class="cancel-no"
                      type="button"
                      onclick={() => (confirmingCancel = false)}
                      disabled={busy}>Не отменять</button
                    >
                  </div>
                {:else}
                  <button
                    class="cancel"
                    type="button"
                    onclick={() => (confirmingCancel = true)}
                    disabled={busy}>Отменить заказ</button
                  >
                {/if}
              {/if}
            </div>
          {/if}
        </section>
      {/if}

      <div class="facts">
        <section class="fact-card" aria-label="Покупатель">
          <span class="label">Покупатель</span>
          <strong class="big-name">{order.recipientName}</strong>
          <a class="call" href={`tel:${order.phone}`}
            ><Icon name="phone" size={16} />{order.phone}</a
          >
          {#if order.comment}<p class="comment">«{order.comment}»</p>{/if}
        </section>
        <section class="fact-card" aria-label="Получение">
          <span class="label">Получение</span>
          <strong class="big-name with-icon"
            ><Icon name={order.deliveryMethod} size={20} />{methodLabel[
              order.deliveryMethod
            ]}</strong
          >
          {#if order.address || order.locality}<span
              >{[order.postalCode, order.locality, order.address]
                .filter(Boolean)
                .join(', ')}</span
            >{/if}
          {#if order.warehouse}<small>Со склада {order.warehouse.name}</small
            >{/if}
          {#if order.trackingNumber}<small
              >Трек-номер {order.trackingNumber}</small
            >{/if}
        </section>
      </div>

      <section class="goods" aria-label="Товары">
        <span class="label">Товары</span>
        {#each order.items as line (line.variantId)}
          <div class="good">
            <span class="good-hex" aria-hidden="true"
              ><Icon name="products" size={22} /></span
            >
            <span class="good-name">
              <strong>{line.name}</strong>
              <small>{line.variantName}, {line.sku}</small>
            </span>
            <span class="qty"
              >{line.quantity} × {short(line.unitPriceMinor)}</span
            >
            <b>{lei(line.unitPriceMinor * line.quantity)}</b>
          </div>
        {/each}
        <dl class="sum">
          <div>
            <dt>Товары</dt>
            <dd>{lei(order.itemsTotalMinor)}</dd>
          </div>
          {#if order.promoMinor > 0}
            <div class="discount">
              <dt>Промокод {order.promoCode}</dt>
              <dd>−{lei(order.promoMinor)}</dd>
            </div>
          {/if}
          {#if order.bonusMinor > 0}
            <div class="discount">
              <dt>Оплачено баллами</dt>
              <dd>−{lei(order.bonusMinor)}</dd>
            </div>
          {/if}
          {#if order.discountMinor > 0}
            <div class="discount">
              <dt>Скидка уровня «{order.discountLabel}»</dt>
              <dd>−{lei(order.discountMinor)}</dd>
            </div>
          {/if}
          <div>
            <dt>Доставка</dt>
            <dd>
              {order.deliveryMethod === 'pickup'
                ? 'самовывоз'
                : order.deliveryPriceMinor === null
                  ? 'не указана'
                  : lei(order.deliveryPriceMinor)}
            </dd>
          </div>
          <div class="total">
            <dt>Итого</dt>
            <dd>
              {lei(
                order.totalMinor ??
                  order.itemsTotalMinor -
                    order.discountMinor -
                    order.bonusMinor -
                    order.promoMinor,
              )}
            </dd>
          </div>
        </dl>
      </section>

      <section class="history" aria-label="История">
        <span class="label">История</span>
        <ol>
          {#each order.history as step (step.at + step.status)}
            <li>
              <svg viewBox="0 0 30 34" aria-hidden="true"
                ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"
                ></polygon></svg
              >
              <strong>{statusLabel[step.status]}</strong>
              <span
                >{dayLabel(step.at).toLowerCase()}, {time.format(
                  new Date(step.at),
                )}</span
              >
            </li>
          {/each}
        </ol>
      </section>
    </article>
  {/if}
</div>

<style>
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem 1.25rem;
    margin-bottom: 1.1rem;
  }
  h1 {
    margin: 0;
    font-family: var(--font-display);
    font-size: clamp(1.75rem, 3vw, 2.125rem);
    font-weight: 800;
    letter-spacing: -0.04em;
    line-height: 1.05;
  }
  .search {
    display: flex;
    flex: 1 1 20rem;
    align-items: center;
    gap: 0.625rem;
    min-height: 2.875rem;
    padding: 0 1rem;
    border: 1px solid #e2dbc8;
    border-radius: var(--radius-pill);
    background: var(--color-paper);
    color: var(--color-muted);
  }
  .search input {
    flex: 1;
    min-width: 0;
    min-height: 0;
    padding: 0;
    border: 0;
    background: transparent;
    box-shadow: none;
    outline: none;
  }
  .queue {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 1.1rem;
  }
  .list,
  .detail {
    border-radius: var(--radius-md);
    background: var(--color-paper);
    box-shadow:
      0 1px 0 rgb(23 21 15 / 4%),
      0 0.875rem 2.5rem rgb(23 21 15 / 5%);
  }
  .list {
    flex: 1 1 22.5rem;
    min-width: 0;
    max-width: 26.25rem;
    overflow: hidden;
  }

  /* Новые заказы: медовая полоса, только на телефоне. */
  .new-strip {
    display: none;
  }
  .tabs-wrap {
    padding: 0.75rem 0.75rem 0.625rem;
    border-bottom: 1px solid #efe9da;
  }
  .tabs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.125rem;
    padding: 0.1875rem;
    border-radius: var(--radius-pill);
    background: var(--color-sand);
  }
  .tabs button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.375rem;
    min-height: 2.125rem;
    padding: 0 0.25rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--color-muted);
    font-size: 0.8125rem;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background-color 0.25s,
      color 0.25s;
  }
  .tabs button:hover,
  .tabs .fresh {
    color: var(--color-ink);
  }
  .tabs .fresh {
    font-weight: 700;
  }
  .tabs button[aria-pressed='true'] {
    background: var(--color-ink);
    color: #ffffff;
    font-weight: 700;
  }
  .dot {
    width: 0.4375rem;
    height: 0.4375rem;
    border-radius: 50%;
    background: var(--color-honey);
  }
  .day {
    margin: 0;
    padding: 0.75rem 1.125rem 0.25rem;
    color: var(--color-muted);
    font-size: 0.75rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  ul,
  ol {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .list ul {
    display: grid;
    gap: 0.125rem;
    padding: 0.25rem 0.5rem 0.625rem;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    padding: 0.75rem;
    border: 0;
    border-radius: 1rem;
    background: transparent;
    color: var(--color-ink);
    text-align: left;
    cursor: pointer;
    transition:
      background-color 0.2s,
      box-shadow 0.2s;
  }
  .row:hover {
    background: #faf8f1;
  }
  .row[aria-current='true'] {
    background: var(--color-paper);
    box-shadow:
      0 0 0 2px var(--color-ink),
      0 0.5rem 1.25rem rgb(23 21 15 / 8%);
  }
  .way {
    display: grid;
    flex: none;
    place-items: center;
    width: 2.5rem;
    height: 2.5rem;
    border-radius: 0.75rem;
    background: var(--color-sand);
    color: #3d3829;
  }
  .who {
    display: grid;
    flex: 1;
    gap: 0.0625rem;
    min-width: 0;
  }
  .line {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    overflow: hidden;
    white-space: nowrap;
  }
  .line strong {
    font-weight: 750;
    letter-spacing: 0.01em;
  }
  .line small {
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .line small.online {
    color: #6b4b00;
    font-weight: 700;
  }
  .name {
    overflow: hidden;
    color: #3d3829;
    font-size: 0.875rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .end {
    display: grid;
    justify-items: end;
    gap: 0.25rem;
  }
  .end b {
    font-family: var(--font-display);
    font-size: 0.875rem;
    font-weight: 700;
    letter-spacing: -0.02em;
    white-space: nowrap;
  }
  .pill {
    padding: 0.125rem 0.5625rem;
    border-radius: var(--radius-pill);
    background: #efe9da;
    color: #3d3829;
    font-size: 0.75rem;
    font-weight: 700;
    white-space: nowrap;
  }
  .pill.new {
    background: var(--color-honey);
    color: var(--color-ink);
  }
  .pill.confirmed {
    background: var(--color-honey-soft);
    color: #6b4b00;
  }
  .pill.shipped {
    background: #e4eef6;
    color: #1f5f8b;
  }
  .pill.completed {
    background: var(--color-ink);
    color: #ffffff;
  }
  .pill.cancelled {
    background: #fbe9e7;
    color: #8f1c13;
  }
  .pill.big {
    padding: 0.3125rem 0.75rem;
    font-size: 0.8125rem;
    font-weight: 750;
  }
  .empty {
    margin: 0;
    padding: 1.5rem 1.25rem;
    color: var(--color-muted);
  }
  .list footer {
    display: flex;
    justify-content: center;
    padding: 0.5rem 0 1rem;
  }

  /* Выбранный заказ. */
  .detail {
    display: grid;
    flex: 999 1 32.5rem;
    gap: 1.25rem;
    min-width: 0;
    padding: 1.5rem;
  }
  .detail-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 0.625rem 0.875rem;
  }
  .back {
    display: none;
  }
  .title {
    display: grid;
    flex: 1;
    gap: 0.125rem;
    min-width: 12rem;
  }
  h2 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1.5rem;
    font-weight: 800;
    letter-spacing: -0.03em;
  }
  .title span {
    color: var(--color-muted);
    font-size: 0.875rem;
  }
  .message {
    margin: 0;
  }

  /* Путь сотами: пройденные медовые с галочкой, текущий графитовый. */
  .path {
    display: grid;
    grid-auto-columns: minmax(0, 1fr);
    grid-auto-flow: column;
  }
  .path li {
    position: relative;
    display: grid;
    justify-items: center;
    gap: 0.5rem;
    color: #8a8270;
    font-size: 0.8125rem;
    font-weight: 600;
    text-align: center;
  }
  .path li:not(:last-child)::after {
    position: absolute;
    top: 1rem;
    left: 50%;
    width: 100%;
    height: 3px;
    background: #e9e3d3;
    content: '';
    transition: background-color 0.4s;
  }
  .path li.done::after {
    background: var(--color-honey);
  }
  .path svg {
    position: relative;
    z-index: 1;
    width: 1.875rem;
    height: 2.125rem;
  }
  .path polygon {
    fill: #ffffff;
    stroke: #e2dbc8;
    stroke-width: 2;
    transition:
      fill 0.4s,
      stroke 0.4s;
  }
  .path .tick {
    fill: none;
    stroke: transparent;
    stroke-width: 2.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .path circle {
    fill: transparent;
  }
  .path .done,
  .path .now {
    color: var(--color-ink);
  }
  .path .now {
    font-weight: 800;
  }
  .path .done polygon {
    fill: var(--color-honey);
    stroke: var(--color-honey);
  }
  .path .done .tick {
    stroke: var(--color-ink);
  }
  .path .now polygon {
    fill: var(--color-ink);
    stroke: var(--color-ink);
  }
  .path .now circle {
    fill: var(--color-honey);
  }

  /* Что дальше: графитовая карточка, справа одна медовая кнопка. */
  .next {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    gap: 1.125rem 1.5rem;
    overflow: hidden;
    padding: 1.375rem 1.5rem;
    border-radius: 1.5rem;
    background: var(--color-night);
    color: #ffffff;
  }
  .next::after {
    position: absolute;
    right: -3rem;
    bottom: -5rem;
    width: 13.75rem;
    height: 15.625rem;
    background: var(--color-honey);
    clip-path: polygon(50% 0, 100% 25%, 100% 75%, 50% 100%, 0 75%, 0 25%);
    opacity: 0.07;
    content: '';
    pointer-events: none;
  }
  .next-main {
    position: relative;
    z-index: 1;
    display: flex;
    flex: 1 1 18.75rem;
    gap: 1rem;
  }
  .next-hex {
    flex: none;
    width: 3rem;
    height: 3.375rem;
  }
  .next-hex polygon {
    fill: var(--color-honey);
  }
  .next-hex text {
    fill: var(--color-ink);
    font-family: var(--font-display);
    font-size: 12px;
    font-weight: 800;
  }
  .next-body {
    display: grid;
    flex: 1;
    align-content: start;
    gap: 0.625rem;
    min-width: 0;
  }
  .step-of {
    color: var(--color-night-muted);
    font-size: 0.75rem;
    font-weight: 800;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  h3 {
    margin: -0.5rem 0 0;
    font-family: var(--font-display);
    font-size: 1.25rem;
    font-weight: 800;
    letter-spacing: -0.03em;
  }
  .tasks {
    display: grid;
    gap: 0.375rem;
  }
  .tasks button,
  .fact {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    width: 100%;
    padding: 0.375rem 0;
    border: 0;
    background: transparent;
    color: #ffffff;
    font-size: 0.9375rem;
    text-align: left;
  }
  .tasks button {
    cursor: pointer;
  }
  .box {
    display: grid;
    flex: none;
    place-items: center;
    width: 1.375rem;
    height: 1.375rem;
    border: 2px solid #8a8270;
    border-radius: 50%;
    color: transparent;
    transition:
      background-color 0.25s,
      border-color 0.25s,
      color 0.25s;
  }
  .tasks .on,
  .fact {
    color: var(--color-night-muted);
  }
  .tasks .on .task-text {
    text-decoration: line-through;
  }
  .on .box,
  .fact.done .box {
    border-color: var(--color-honey);
    background: var(--color-honey);
    color: var(--color-ink);
  }
  .fact.info .box {
    border-color: var(--color-night-line);
  }
  .dark-field {
    display: grid;
    gap: 0.375rem;
    max-width: 18rem;
    color: var(--color-night-muted);
    font-size: 0.8125rem;
    font-weight: 650;
  }
  .dark-field input {
    border-color: var(--color-night-line);
    background: var(--color-night-raised);
    color: #ffffff;
  }
  .next-actions {
    position: relative;
    z-index: 1;
    display: flex;
    flex: 0 1 15rem;
    flex-direction: column;
    justify-content: center;
    gap: 0.625rem;
  }
  .advance {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    width: 100%;
    min-height: 3.375rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--color-honey);
    color: var(--color-ink);
    font-size: 1rem;
    font-weight: 800;
    box-shadow: 0 0.625rem 1.5rem rgb(245 183 0 / 25%);
    cursor: pointer;
    transition:
      transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1),
      box-shadow 0.2s;
  }
  .advance:hover {
    transform: translateY(-2px);
  }
  .advance:active {
    transform: scale(0.97);
  }
  .advance:disabled {
    opacity: 0.6;
  }
  .cancel {
    align-self: center;
    min-height: 2.25rem;
    padding: 0 0.75rem;
    border: 0;
    background: transparent;
    color: #f3b1a8;
    font-size: 0.875rem;
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .wait {
    margin: 0;
    color: var(--color-night-muted);
    font-size: 0.875rem;
    font-weight: 600;
    text-align: center;
  }
  .warning {
    margin: 0;
    color: #f3b1a8;
    font-size: 0.875rem;
    font-weight: 600;
  }
  .cancel-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.5rem;
  }
  .cancel-yes,
  .cancel-no {
    min-height: 2.5rem;
    border: 0;
    border-radius: var(--radius-pill);
    font-size: 0.875rem;
    font-weight: 700;
    cursor: pointer;
  }
  .cancel-yes {
    background: #fbe9e7;
    color: #8f1c13;
  }
  .cancel-no {
    background: var(--color-night-raised);
    color: #ffffff;
  }

  /* Покупатель и получение. */
  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 0.875rem;
  }
  .fact-card {
    display: grid;
    flex: 1 1 15rem;
    align-content: start;
    gap: 0.625rem;
    padding: 1rem 1.125rem;
    border-radius: 1.25rem;
    background: #faf8f1;
  }
  .label {
    color: var(--color-muted);
    font-size: 0.75rem;
    font-weight: 800;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .big-name {
    font-size: 1.0625rem;
    font-weight: 750;
  }
  .with-icon {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
  }
  .fact-card small {
    color: var(--color-muted);
    font-size: 0.875rem;
  }
  .call {
    display: inline-flex;
    justify-self: start;
    align-items: center;
    gap: 0.5rem;
    min-height: 2.5rem;
    padding: 0 0.875rem;
    border-radius: var(--radius-pill);
    background: var(--color-ink);
    color: #ffffff;
    font-weight: 650;
    text-decoration: none;
  }
  .call :global(svg) {
    color: var(--color-honey);
  }
  .call:hover {
    color: #ffffff;
  }
  .comment {
    margin: 0;
    padding: 0.625rem 0.75rem;
    border-radius: 0.875rem;
    background: var(--color-paper);
    color: #3d3829;
    font-size: 0.875rem;
    box-shadow: inset 0 0 0 1px #efe9da;
  }

  /* Товары и итог. */
  .goods,
  .history {
    display: grid;
    gap: 0.625rem;
  }
  .good {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    padding: 0.625rem 0;
    border-bottom: 1px solid #f3eee2;
  }
  .good-hex {
    display: grid;
    flex: none;
    place-items: center;
    width: 3.25rem;
    height: 3.25rem;
    border-radius: 0.875rem;
    background: var(--color-sand);
    color: var(--color-muted);
  }
  .good-name {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .good-name strong {
    font-weight: 700;
  }
  .good-name small,
  .qty {
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .qty {
    white-space: nowrap;
  }
  .good b {
    min-width: 7.5rem;
    font-family: var(--font-display);
    font-weight: 700;
    letter-spacing: -0.02em;
    text-align: right;
    white-space: nowrap;
  }
  .sum {
    display: grid;
    justify-self: end;
    gap: 0.375rem;
    width: min(20rem, 100%);
    margin: 0;
    padding-top: 0.25rem;
  }
  .sum div {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    color: var(--color-muted);
  }
  .sum dd {
    margin: 0;
  }
  .sum .discount {
    color: #4b3a00;
    font-weight: 650;
  }
  .sum .total {
    align-items: baseline;
    padding-top: 0.375rem;
    border-top: 1px solid #efe9da;
    color: var(--color-ink);
  }
  .total dt {
    font-weight: 750;
  }
  .total dd {
    font-family: var(--font-display);
    font-size: 1.375rem;
    font-weight: 800;
    letter-spacing: -0.03em;
  }
  .history ol {
    display: grid;
    gap: 0.625rem;
  }
  .history li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.75rem;
  }
  .history svg {
    width: 1rem;
    height: 1.125rem;
    fill: var(--color-honey);
  }
  .history li span {
    color: var(--color-muted);
    font-size: 0.875rem;
  }

  /* Телефон и планшет: список и заказ — отдельные экраны. */
  @media (max-width: 63.99rem) {
    .queue {
      display: block;
    }
    .list {
      max-width: none;
      overflow: visible;
      border-radius: 0;
      background: transparent;
      box-shadow: none;
    }
    .showing .list,
    .hidden-phone {
      display: none;
    }
    .new-strip {
      display: flex;
      align-items: center;
      gap: 0.875rem;
      width: 100%;
      margin-bottom: 0.625rem;
      padding: 0.75rem 0.875rem 0.75rem 0.75rem;
      border: 0;
      border-radius: 1.375rem;
      background: var(--color-honey);
      color: var(--color-ink);
      text-align: left;
      box-shadow: 0 0.625rem 1.5rem rgb(245 183 0 / 30%);
      cursor: pointer;
    }
    .strip-hex {
      position: relative;
      display: grid;
      flex: none;
      place-items: center;
      width: 2.875rem;
      height: 3.25rem;
    }
    .strip-hex svg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      fill: var(--color-ink);
    }
    .strip-hex .pulse {
      fill: none;
      stroke: var(--color-ink);
      stroke-width: 1.5;
      animation: pulse 1.8s cubic-bezier(0.16, 1, 0.3, 1) infinite;
    }
    .strip-hex b {
      position: relative;
      color: var(--color-honey);
      font-family: var(--font-display);
      font-size: 1.25rem;
    }
    .strip-text {
      display: grid;
      flex: 1;
    }
    .strip-text small {
      color: #4b3a00;
      font-size: 0.8125rem;
      font-weight: 600;
    }
    .tabs-wrap {
      padding: 0 0 0.25rem;
      border: 0;
    }
    .tabs {
      background: #e9e3d3;
    }
    .tabs button {
      min-height: 2.375rem;
    }
    .list ul {
      gap: 0.5rem;
      padding: 0.25rem 0 0.5rem;
    }
    .row {
      padding: 0.875rem;
      border-radius: 1.25rem;
      background: var(--color-paper);
    }
    .detail {
      padding: 1rem;
    }
    .back {
      display: grid;
      flex: none;
      place-items: center;
      width: 2.5rem;
      height: 2.5rem;
      padding: 0;
      border: 1px solid #e2dbc8;
      border-radius: 50%;
      background: var(--color-paper);
      color: var(--color-ink);
      rotate: 180deg;
      cursor: pointer;
    }
    .title {
      min-width: 0;
    }
    h2 {
      font-size: 1.125rem;
    }
    .next {
      padding: 1rem;
    }
    /* Кнопка шага парит внизу экрана вместо нижнего меню. */
    .advance {
      position: fixed;
      z-index: 45;
      right: 1rem;
      bottom: 1.125rem;
      left: 1rem;
      width: auto;
      min-height: 3.625rem;
      background: var(--color-ink);
      color: #ffffff;
      box-shadow:
        0 1.125rem 2.25rem rgb(23 21 15 / 32%),
        0 0 0 4px rgb(244 241 232 / 90%);
    }
    .advance :global(svg) {
      color: var(--color-honey);
    }
    .good {
      flex-wrap: wrap;
    }
    .good b {
      min-width: 0;
      margin-left: auto;
    }
  }
  @media (max-width: 47.99rem) {
    .path span {
      font-size: 0.6875rem;
    }
    /* Пять подписей в ряд на телефоне налезают друг на друга: видна только текущая,
       остальные остаются для экранного диктора. */
    .path li:not(.now) span {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .path li.now span {
      white-space: nowrap;
    }
    /* Строка товара: название во всю ширину, под ним количество и сумма. */
    .good {
      display: grid;
      grid-template-columns: 3.25rem minmax(0, 1fr) auto;
      grid-template-areas:
        'hex name name'
        'hex qty total';
      align-items: center;
      gap: 0.25rem 0.875rem;
    }
    .good-hex {
      grid-area: hex;
      align-self: start;
    }
    .good-name {
      grid-area: name;
    }
    .qty {
      grid-area: qty;
    }
    .good b {
      grid-area: total;
      min-width: 0;
    }
  }
  @keyframes pulse {
    0% {
      opacity: 0.55;
      scale: 1;
    }
    100% {
      opacity: 0;
      scale: 1.7;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .strip-hex .pulse {
      animation: none;
      opacity: 0;
    }
  }
</style>
