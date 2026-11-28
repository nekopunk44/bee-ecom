<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import type { components } from '@bee/api-client';
  import { api, errorText } from '../lib/catalog';
  import Icon from './Icon.svelte';
  import Pager from './Pager.svelte';
  /*
   * Склады и остатки: сверху склады карточками, ниже товары с вариантами — по
   * колонке на склад. Строка раскрывает правку: сначала что случилось, потом
   * сколько; кнопка говорит, что именно произойдёт. На телефоне — список одного
   * склада и шторка снизу.
   */
  type Overview = components['schemas']['InventoryOverview'];
  type Item = Overview['items'][number];
  type Variant = Item['variants'][number];
  type Warehouse = Overview['warehouses'][number];
  let {
    permissions,
    onExpired,
    tools,
  }: { permissions: string[]; onExpired: () => void; tools?: Snippet } =
    $props();

  const pageSize = 20;
  // Причина задаёт направление: приёмка и возврат добавляют, брак списывает,
  // пересчёт записывает фактическое число.
  const reasons = [
    {
      label: 'Приёмка',
      hint: 'Пришло от поставщика',
      mode: 'add',
      verb: 'Принять',
      icon: 'M4 8l8-4 8 4v9l-8 4-8-4V8zM12 9v6M9 12l3 3 3-3',
    },
    {
      label: 'Пересчёт',
      hint: 'Сверили, сколько есть',
      mode: 'set',
      verb: 'Записать',
      icon: 'M8 3h8v4H8zM6 5H4v16h16V5h-2M8 14l3 3 5-6',
    },
    {
      label: 'Брак',
      hint: 'Испорчено, списать',
      mode: 'remove',
      verb: 'Списать',
      icon: 'M12 3l10 17H2L12 3zM12 10v4M12 17.5v.5',
    },
    {
      label: 'Возврат',
      hint: 'Вернул покупатель',
      mode: 'add',
      verb: 'Вернуть на склад',
      icon: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
    },
  ] as const;

  let warehouses = $state<Warehouse[]>([]);
  let items = $state<Item[]>([]);
  let total = $state(0);
  let query = $state('');
  let page = $state(1);
  let loading = $state(false);
  let error = $state('');
  let notice = $state('');
  let narrow = $state(false);
  let shown = $state(''); // склад, который виден на телефоне

  // Правка остатка: открытый вариант, склад, причина и количество.
  let open = $state<{ item: Item; variant: Variant } | null>(null);
  let where = $state('');
  let reason = $state(0);
  let amount = $state(1);
  let counted = $state(0);
  let busy = $state(false);
  let pendingKey = '';
  let pendingPayload = '';

  // Новый склад.
  let adding = $state(false);
  let warehouseCode = $state('');
  let warehouseName = $state('');

  const canAdjust = $derived(permissions.includes('inventory.adjust'));
  const canManage = $derived(permissions.includes('warehouses.manage'));
  const pages = $derived(Math.max(1, Math.ceil(total / pageSize)));
  const count = new Intl.NumberFormat('ru-MD');

  async function load() {
    loading = true;
    error = '';
    try {
      const result = await api.GET('/api/v1/admin/inventory', {
        params: {
          query: {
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
      warehouses = result.data.warehouses;
      items = result.data.items;
      total = result.data.total;
      if (!warehouses.some((w) => w.id === shown))
        shown = warehouses[0]?.id ?? '';
    } catch {
      error = errorText();
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    const media = matchMedia('(max-width: 47.99rem)');
    const sync = () => (narrow = media.matches);
    sync();
    media.addEventListener('change', sync);
    void load();
    return () => media.removeEventListener('change', sync);
  });

  const balance = (variant: Variant, warehouseId: string) =>
    variant.balances.find((b) => b.warehouseId === warehouseId) ?? {
      onHand: 0,
      reserved: 0,
    };
  const sum = (variant: Variant) =>
    variant.balances.reduce((all, b) => all + b.onHand, 0);
  const level = (n: number) => (n === 0 ? 'out' : n <= 5 ? 'low' : '');
  const variantTitle = (item: Item, variant: Variant) =>
    item.variants.length > 1
      ? `${item.name}, ${variant.name.toLowerCase()}`
      : item.name;
  /** «Кишинёв, основной склад» → город крупно, остальное подписью. */
  function place(warehouse: Warehouse) {
    const [city, ...rest] = warehouse.name.split(',');
    const kind = rest.join(',').trim();
    return {
      city: (city ?? '').trim(),
      kind: kind
        ? kind.charAt(0).toUpperCase() + kind.slice(1)
        : warehouse.code,
    };
  }
  function positions(n: number) {
    const word =
      n % 10 === 1 && n % 100 !== 11
        ? 'позиция'
        : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)
          ? 'позиции'
          : 'позиций';
    return `${n} ${word}`;
  }

  function toggle(item: Item, variant: Variant, warehouseId = '') {
    if (!canAdjust) return;
    if (open?.variant.id === variant.id && !warehouseId) {
      open = null;
      return;
    }
    open = { item, variant };
    where = warehouseId || shown || warehouses[0]?.id || '';
    reason = 0;
    amount = 1;
    counted = balance(variant, where).onHand;
    notice = '';
    error = '';
  }
  function pickWarehouse(id: string) {
    where = id;
    if (open) counted = balance(open.variant, id).onHand;
  }
  function pickReason(index: number) {
    reason = index;
    amount = 1;
    if (open) counted = balance(open.variant, where).onHand;
  }

  // Что произойдёт при нажатии: изменение и текст кнопки.
  const current = $derived(
    open ? balance(open.variant, where) : { onHand: 0, reserved: 0 },
  );
  const choice = $derived(reasons[reason] ?? reasons[0]);
  const mode = $derived(choice.mode);
  // Списать можно только свободное: отложенное под заказы трогать нельзя.
  const free = $derived(current.onHand - current.reserved);
  const take = $derived(Math.min(amount, free));
  const delta = $derived(
    mode === 'add'
      ? amount
      : mode === 'remove'
        ? -take
        : counted - current.onHand,
  );
  const stepValue = $derived(
    mode === 'set' ? counted : mode === 'remove' ? take : amount,
  );
  const applyText = $derived(
    mode === 'set'
      ? delta === 0
        ? 'Без изменений'
        : 'Записать'
      : mode === 'remove' && take === 0
        ? 'Нечего списывать'
        : choice.verb,
  );
  function minus() {
    if (mode === 'set') counted = Math.max(counted - 1, current.reserved);
    else amount = Math.max(stepValue - 1, 1);
  }
  function plus() {
    if (mode === 'set') counted += 1;
    else if (mode === 'remove')
      amount = Math.min(amount + 1, Math.max(free, 1));
    else amount += 1;
  }

  async function apply() {
    if (!open || !where || delta === 0 || busy) return;
    const before = current.onHand;
    const body = {
      warehouseId: where,
      variantId: open.variant.id,
      delta,
      reason: choice.label,
    };
    const payload = JSON.stringify(body);
    if (pendingPayload !== payload || !pendingKey) {
      pendingPayload = payload;
      pendingKey = crypto.randomUUID();
    }
    busy = true;
    error = '';
    notice = '';
    try {
      const result = await api.POST('/api/v1/admin/inventory/adjustments', {
        body,
        params: { header: { 'Idempotency-Key': pendingKey } },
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
      const name = warehouses.find((w) => w.id === where)?.name ?? '';
      notice = result.data.replayed
        ? 'Повтор запроса распознан: остаток не менялся второй раз.'
        : `${variantTitle(open.item, open.variant)}, ${name.split(',')[0]}: было ${before}, стало ${result.data.onHand}.`;
      pendingKey = '';
      pendingPayload = '';
      open = null;
      await load();
    } catch {
      // Ключ и данные остаются: повтор после обрыва связи не задвоит изменение.
      error = errorText();
    } finally {
      busy = false;
    }
  }

  async function createWarehouse(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    error = '';
    notice = '';
    try {
      const result = await api.POST('/api/v1/admin/warehouses', {
        body: { code: warehouseCode.trim(), name: warehouseName.trim() },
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
      warehouseCode = '';
      warehouseName = '';
      adding = false;
      notice = 'Склад создан.';
      await load();
    } catch {
      error = errorText();
    } finally {
      busy = false;
    }
  }

  function key(event: KeyboardEvent) {
    if (event.key === 'Escape' && open && narrow) open = null;
  }
</script>

<svelte:window onkeydown={key} />

{#snippet editor()}
  {#if open}
    <div class="editor-body">
      <div class="reasons-side">
        <span class="label">Что случилось</span>
        <div class="reasons" role="radiogroup" aria-label="Причина">
          {#each reasons as item, index (item.label)}
            <button
              type="button"
              role="radio"
              aria-checked={reason === index}
              onclick={() => pickReason(index)}
            >
              <span class="reason-hex" aria-hidden="true">
                <svg class="hexagon" viewBox="0 0 30 34"
                  ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"
                  ></polygon></svg
                >
                <svg
                  class="glyph"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"><path d={item.icon}></path></svg
                >
              </span>
              <span class="reason-text">
                <strong>{item.label}</strong>
                <small>{item.hint}</small>
              </span>
            </button>
          {/each}
        </div>
      </div>
      <div class="amount-side">
        {#if warehouses.length > 1}
          <div class="segmented" role="group" aria-label="Склад">
            {#each warehouses as warehouse (warehouse.id)}
              <button
                type="button"
                aria-pressed={where === warehouse.id}
                onclick={() => pickWarehouse(warehouse.id)}
                >{place(warehouse).city}</button
              >
            {/each}
          </div>
        {/if}
        <div class="stepper">
          <button type="button" aria-label="Меньше" onclick={minus}>−</button>
          <span aria-live="polite"
            ><span class="visually-hidden"
              >{mode === 'set' ? 'Стало' : 'Количество'}:
            </span>{stepValue}</span
          >
          <button type="button" aria-label="Больше" onclick={plus}>+</button>
        </div>
        <p class="effect">
          {#if mode === 'set'}
            Сейчас {current.onHand} шт{#if current.reserved}, из них {current.reserved}
              в резерве{/if}
          {:else if mode === 'remove'}
            Свободно {free} шт{#if current.reserved}, ещё {current.reserved} в резерве
              под заказы{/if}
          {:else}
            Было {current.onHand} шт, станет {current.onHand + amount}
          {/if}
        </p>
        <button
          class="apply"
          class:danger={mode === 'remove' && delta !== 0}
          type="button"
          disabled={delta === 0 || busy}
          onclick={apply}><Icon name="check" size={18} />{applyText}</button
        >
      </div>
    </div>
  {/if}
{/snippet}

<header class="head">
  <h1 id="inventory-heading">Склады и остатки</h1>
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
      placeholder="Товар или артикул"
      aria-label="Поиск товара"
    />
  </form>
  {@render tools?.()}
</header>

{#if error}<p role="alert" class="message error">{error}</p>{/if}
{#if notice}<p role="status" class="message">{notice}</p>{/if}

<!-- Склады карточками: сколько лежит и сколько позиций. Последняя плитка — новый склад. -->
<div
  class="cards"
  class:phone-hidden={narrow && warehouses.length > 0}
  aria-busy={loading}
>
  {#each warehouses as warehouse (warehouse.id)}
    {@const at = place(warehouse)}
    <article class="wh-card" aria-label="Склад {warehouse.name}">
      <div class="wh-top">
        <span class="wh-hex" aria-hidden="true">
          <svg viewBox="0 0 30 34"
            ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"></polygon></svg
          >
          <Icon name="inventory" size={18} />
        </span>
        <span class="wh-name">
          <strong>{at.city}</strong>
          <small>{at.kind}</small>
        </span>
      </div>
      <div class="wh-bottom">
        <span class="wh-total"><b>{count.format(warehouse.onHand)}</b> шт</span>
        <small>{positions(warehouse.positions)}</small>
      </div>
    </article>
  {/each}
  {#if canManage}
    {#if adding}
      <form class="wh-card new-form" onsubmit={createWarehouse}>
        <label class="field"
          >Код<input
            bind:value={warehouseCode}
            required
            maxlength="64"
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            placeholder="chisinau"
          /></label
        >
        <label class="field"
          >Название<input
            bind:value={warehouseName}
            required
            maxlength="120"
            placeholder="Кишинёв, основной склад"
          /></label
        >
        <div class="new-actions">
          <button class="create" disabled={busy}>Создать склад</button>
          <button class="ghost" type="button" onclick={() => (adding = false)}
            >Отмена</button
          >
        </div>
      </form>
    {:else}
      <button class="add-tile" type="button" onclick={() => (adding = true)}>
        <span class="add-hex" aria-hidden="true"
          ><svg viewBox="0 0 30 34"
            ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"></polygon><path
              d="M15 11v12M9 17h12"
            ></path></svg
          ></span
        >
        Новый склад
      </button>
    {/if}
  {/if}
</div>

{#if !warehouses.length && !loading}
  <p class="empty">Складов пока нет. Создайте первый, чтобы вести остатки.</p>
{:else if narrow}
  <!-- Телефон: остатки одного склада списком, правка — шторкой снизу. -->
  {#if warehouses.length > 1}
    <div class="segmented phone-tabs" role="group" aria-label="Склад">
      {#each warehouses as warehouse (warehouse.id)}
        <button
          type="button"
          aria-pressed={shown === warehouse.id}
          onclick={() => (shown = warehouse.id)}>{place(warehouse).city}</button
        >
      {/each}
    </div>
  {/if}
  <ul class="phone-list" aria-label="Остатки">
    {#each items as item (item.productId)}
      {#each item.variants as variant (variant.id)}
        {@const here = balance(variant, shown)}
        <li>
          <button
            type="button"
            class:current={open?.variant.id === variant.id}
            disabled={!canAdjust}
            aria-label="{variantTitle(item, variant)}: {here.onHand} шт"
            onclick={() => toggle(item, variant, shown)}
          >
            {#if item.image}<img src={item.image} alt="" />{:else}<span
                class="no-photo"><Icon name="image" size={20} /></span
              >{/if}
            <span class="phone-name">
              <strong>{variantTitle(item, variant)}</strong>
              {#if here.reserved}<small class="reserve"
                  >{here.reserved} в резерве</small
                >{:else}<small>{variant.sku}</small>{/if}
            </span>
            <b class="qty {level(here.onHand)}">{here.onHand}</b>
          </button>
        </li>
      {/each}
    {/each}
  </ul>
{:else}
  <section class="panel-stock" aria-label="Остатки" aria-busy={loading}>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">Товар</th>
            {#each warehouses as warehouse (warehouse.id)}
              <th scope="col" class="num">{place(warehouse).city}</th>
            {/each}
            <th scope="col" class="num">Всего</th>
            {#if canAdjust}<th scope="col"
                ><span class="visually-hidden">Изменить</span></th
              >{/if}
          </tr>
        </thead>
        <tbody>
          {#each items as item (item.productId)}
            <tr class="group">
              <td colspan={warehouses.length + 3}>
                <span class="group-name">
                  {#if item.image}<img src={item.image} alt="" />{:else}<span
                      class="no-photo"><Icon name="image" size={18} /></span
                    >{/if}
                  <strong>{item.name}</strong>
                </span>
              </td>
            </tr>
            {#each item.variants as variant (variant.id)}
              {@const isOpen = open?.variant.id === variant.id}
              <!-- Мышью строка раскрывается целиком; с клавиатуры — кнопкой в конце. -->
              <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
              <tr
                class="var-row"
                class:open={isOpen}
                class:clickable={canAdjust}
                onclick={() => toggle(item, variant)}
              >
                <td>
                  <span class="var-name">
                    <span>{variant.name}</span>
                    <small>{variant.sku}</small>
                  </span>
                </td>
                {#each warehouses as warehouse (warehouse.id)}
                  {@const here = balance(variant, warehouse.id)}
                  <td class="num">
                    <span class="cell">
                      <b class="here {level(here.onHand)}">{here.onHand}</b>
                      {#if here.reserved}<small class="reserve"
                          >{here.reserved} в резерве</small
                        >{/if}
                    </span>
                  </td>
                {/each}
                <td class="num"
                  ><b class="qty {level(sum(variant))}">{sum(variant)}</b></td
                >
                {#if canAdjust}
                  <td class="end">
                    <button
                      class="edit-btn"
                      type="button"
                      aria-expanded={isOpen}
                      aria-label={isOpen
                        ? 'Скрыть правку остатка'
                        : `Изменить остаток: ${variantTitle(item, variant)}`}
                      onclick={(event) => {
                        event.stopPropagation();
                        toggle(item, variant);
                      }}><Icon name="arrow" size={18} /></button
                    >
                  </td>
                {/if}
              </tr>
              {#if isOpen}
                <tr class="editor-row">
                  <td colspan={warehouses.length + 3}>
                    {@render editor()}
                  </td>
                </tr>
              {/if}
            {/each}
          {/each}
        </tbody>
      </table>
    </div>
    {#if !items.length && !loading}<p class="empty">
        {query.trim()
          ? 'Ничего не нашлось. Попробуйте другое название или артикул.'
          : 'На витрине пока нет товаров.'}
      </p>{/if}
  </section>
{/if}

{#if pages > 1}
  <footer class="pager-row">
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

{#if open && narrow}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div
    class="sheet-backdrop"
    aria-hidden="true"
    onclick={() => (open = null)}
  ></div>
  <div
    class="sheet"
    role="dialog"
    aria-modal="true"
    aria-labelledby="sheet-title"
  >
    <span class="grip" aria-hidden="true"></span>
    <div class="sheet-head">
      {#if open.item.image}<img src={open.item.image} alt="" />{/if}
      <div>
        <h2 id="sheet-title">{variantTitle(open.item, open.variant)}</h2>
        <small>{open.variant.sku}</small>
      </div>
      <button
        class="sheet-close"
        type="button"
        aria-label="Закрыть"
        onclick={() => (open = null)}><Icon name="close" size={18} /></button
      >
    </div>
    {@render editor()}
  </div>
{/if}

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
    font-size: clamp(1.5rem, 3vw, 2.125rem);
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
  .message {
    margin: 0 0 1rem;
  }

  /* Карточки складов. */
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
    gap: 0.875rem;
    margin-bottom: 1.1rem;
  }
  .wh-card {
    display: grid;
    align-content: space-between;
    gap: 1.25rem;
    padding: 1.1rem 1.25rem;
    border-radius: var(--radius-md);
    background: var(--color-paper);
    box-shadow:
      0 1px 0 rgb(23 21 15 / 4%),
      0 0.875rem 2.5rem rgb(23 21 15 / 5%);
  }
  .wh-top {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .wh-hex {
    position: relative;
    display: grid;
    flex: none;
    place-items: center;
    width: 2.375rem;
    height: 2.625rem;
    color: var(--color-ink);
  }
  .wh-hex svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    fill: var(--color-honey);
  }
  .wh-hex :global(svg:last-child) {
    position: relative;
    width: 1.125rem;
    height: 1.125rem;
    fill: none;
  }
  .wh-name {
    display: grid;
  }
  .wh-name strong {
    font-size: 1.0625rem;
    font-weight: 750;
  }
  .wh-name small,
  .wh-bottom small {
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .wh-bottom {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5rem;
  }
  .wh-total {
    color: var(--color-muted);
    font-weight: 650;
  }
  .wh-total b {
    color: var(--color-ink);
    font-family: var(--font-display);
    font-size: 1.75rem;
    font-weight: 800;
    letter-spacing: -0.04em;
  }
  .add-tile {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    min-height: 8.5rem;
    border: 2px dashed #e2dbc8;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--color-ink);
    font-size: 0.9375rem;
    font-weight: 700;
    cursor: pointer;
    transition:
      background-color 0.25s,
      border-color 0.25s;
  }
  .add-tile:hover {
    border-color: var(--color-honey);
    background: var(--color-honey-soft);
  }
  .add-hex svg {
    width: 2.5rem;
    height: 2.875rem;
    transition: transform 0.5s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  .add-tile:hover .add-hex svg {
    transform: rotate(60deg);
  }
  .add-hex polygon {
    fill: var(--color-honey);
  }
  .add-hex path {
    fill: none;
    stroke: var(--color-ink);
    stroke-width: 2.2;
    stroke-linecap: round;
  }
  .new-form {
    gap: 0.625rem;
  }
  .field {
    display: grid;
    gap: 0.3rem;
    font-size: 0.8125rem;
    font-weight: 650;
  }
  .new-actions {
    display: flex;
    gap: 0.5rem;
  }
  .create,
  .ghost {
    min-height: 2.5rem;
    padding: 0 1rem;
    border-radius: var(--radius-pill);
    font-size: 0.875rem;
    font-weight: 700;
    cursor: pointer;
  }
  .create {
    flex: 1;
    border: 0;
    background: var(--color-ink);
    color: #ffffff;
  }
  .ghost {
    border: 1px solid #e2dbc8;
    background: var(--color-paper);
    color: var(--color-ink);
  }

  /* Таблица остатков. */
  .panel-stock {
    overflow: hidden;
    border-radius: var(--radius-md);
    background: var(--color-paper);
    box-shadow:
      0 1px 0 rgb(23 21 15 / 4%),
      0 0.875rem 2.5rem rgb(23 21 15 / 5%);
  }
  .table-wrap {
    overflow-x: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th {
    padding: 0.875rem 0.75rem;
    background: #faf8f1;
    color: var(--color-muted);
    font-size: 0.75rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-align: left;
    text-transform: uppercase;
  }
  th:first-child,
  td:first-child {
    padding-left: 1.25rem;
  }
  .num {
    text-align: right;
  }
  td {
    padding: 0.625rem 0.75rem;
    border-bottom: 1px solid #f3eee2;
  }
  .group td {
    padding-top: 1rem;
    padding-bottom: 0.375rem;
    border-bottom: 0;
  }
  .group-name {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .group-name img,
  .group-name .no-photo {
    width: 2.5rem;
    height: 2.5rem;
    border-radius: 0.75rem;
  }
  img {
    flex: none;
    object-fit: cover;
  }
  .no-photo {
    display: grid;
    flex: none;
    place-items: center;
    background: var(--color-sand);
    color: var(--color-muted);
  }
  .var-row td:first-child {
    padding-left: 4.5rem;
  }
  .var-row.clickable {
    cursor: pointer;
  }
  .var-row:hover,
  .var-row.open {
    background: #fbf9f3;
  }
  .var-name {
    display: grid;
  }
  .var-name span {
    font-weight: 650;
  }
  .var-name small {
    color: var(--color-muted);
    font-size: 0.8125rem;
    letter-spacing: 0.02em;
  }
  .cell {
    display: inline-grid;
    justify-items: end;
  }
  .here {
    font-family: var(--font-display);
    font-weight: 700;
  }
  .here.low {
    color: #8a5a00;
  }
  .here.out {
    color: #b5ad98;
  }
  .reserve {
    color: #6b4b00;
    font-size: 0.75rem;
    font-weight: 650;
    white-space: nowrap;
  }
  .qty {
    display: inline-block;
    min-width: 2.5rem;
    padding: 0.1875rem 0.75rem;
    border-radius: var(--radius-pill);
    background: var(--color-sand);
    font-family: var(--font-display);
    font-weight: 800;
    text-align: center;
  }
  .qty.low {
    background: var(--color-honey-soft);
    color: #6b4b00;
  }
  .qty.out {
    background: #fbe9e7;
    color: #8f1c13;
  }
  .end {
    width: 3.5rem;
    padding-right: 1.25rem;
    text-align: right;
  }
  .edit-btn {
    display: inline-grid;
    place-items: center;
    width: 2.25rem;
    height: 2.25rem;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--color-sand);
    color: var(--color-ink);
    rotate: 90deg;
    cursor: pointer;
    transition:
      rotate 0.3s cubic-bezier(0.34, 1.56, 0.64, 1),
      background-color 0.25s,
      color 0.25s;
  }
  .edit-btn[aria-expanded='true'] {
    background: var(--color-ink);
    color: var(--color-honey);
    rotate: -90deg;
  }
  .editor-row td {
    padding: 0 1.25rem 1.25rem 4.5rem;
    background: #fbf9f3;
  }
  .empty {
    margin: 0;
    padding: 1.5rem 1.25rem;
    color: var(--color-muted);
  }
  .pager-row {
    display: flex;
    justify-content: center;
    padding: 1.25rem 0 0;
  }

  /* Правка остатка: что случилось и сколько. */
  .editor-body {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem 1.5rem;
    padding: 1.1rem 1.25rem;
    border-radius: 1.25rem;
    background: var(--color-paper);
    box-shadow: inset 0 0 0 1px #efe9da;
  }
  .reasons-side {
    display: grid;
    flex: 2 1 20rem;
    gap: 0.5rem;
  }
  .label {
    color: var(--color-muted);
    font-size: 0.75rem;
    font-weight: 800;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .reasons {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.5rem;
  }
  .reasons button {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0.625rem;
    border: 0;
    border-radius: 1rem;
    background: #faf8f1;
    box-shadow: inset 0 0 0 1px #efe9da;
    color: var(--color-ink);
    text-align: left;
    cursor: pointer;
    transition:
      background-color 0.25s,
      box-shadow 0.25s;
  }
  .reasons button[aria-checked='true'] {
    background: var(--color-paper);
    box-shadow: 0 0 0 2px var(--color-ink);
  }
  .reason-hex {
    position: relative;
    display: grid;
    flex: none;
    place-items: center;
    width: 2rem;
    height: 2.25rem;
    color: var(--color-muted);
  }
  .hexagon {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    fill: #ece6d6;
    transition: fill 0.25s;
  }
  .glyph {
    position: relative;
    width: 1rem;
    height: 1rem;
  }
  [aria-checked='true'] .hexagon {
    fill: var(--color-honey);
  }
  [aria-checked='true'] .reason-hex {
    color: var(--color-ink);
  }
  .reason-text {
    display: grid;
  }
  .reason-text strong {
    font-weight: 750;
  }
  .reason-text small {
    color: var(--color-muted);
    font-size: 0.75rem;
  }
  .amount-side {
    display: grid;
    flex: 1 1 15rem;
    align-content: start;
    gap: 0.625rem;
  }
  .segmented {
    display: grid;
    grid-auto-columns: minmax(0, 1fr);
    grid-auto-flow: column;
    gap: 0.125rem;
    padding: 0.1875rem;
    border-radius: var(--radius-pill);
    background: var(--color-sand);
  }
  .segmented button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 2.25rem;
    padding: 0 0.5rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--color-ink);
    font-size: 0.875rem;
    font-weight: 700;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background-color 0.25s,
      color 0.25s;
  }
  .segmented button[aria-pressed='true'] {
    background: var(--color-ink);
    color: #ffffff;
  }
  .stepper {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.625rem;
    padding: 0.375rem;
    border-radius: var(--radius-pill);
    background: var(--color-sand);
  }
  .stepper button {
    width: 3rem;
    height: 3rem;
    border: 0;
    border-radius: 50%;
    background: var(--color-paper);
    color: var(--color-ink);
    font-size: 1.5rem;
    font-weight: 700;
    cursor: pointer;
    transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  .stepper button:active {
    transform: scale(0.88);
  }
  .stepper > span {
    font-family: var(--font-display);
    font-size: 1.625rem;
    font-weight: 800;
  }
  .effect {
    margin: 0;
    color: var(--color-muted);
    font-size: 0.8125rem;
    text-align: center;
  }
  .apply {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    min-height: 3.125rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--color-ink);
    color: #ffffff;
    font-size: 1rem;
    font-weight: 800;
    cursor: pointer;
  }
  .apply :global(svg) {
    color: var(--color-honey);
  }
  .apply.danger {
    background: #b42318;
  }
  .apply.danger :global(svg) {
    color: #ffffff;
  }
  .apply:disabled {
    background: #e9e3d3;
    color: #8a8270;
    cursor: default;
  }
  .apply:disabled :global(svg) {
    color: #8a8270;
  }

  /* Телефон: склад вкладкой, список карточками, правка — шторкой. */
  .phone-tabs {
    margin-bottom: 0.625rem;
    background: #e9e3d3;
  }
  .phone-tabs button {
    min-height: 2.375rem;
  }
  .phone-list {
    display: grid;
    gap: 0.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .phone-list button {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    padding: 0.625rem 0.75rem 0.625rem 0.625rem;
    border: 0;
    border-radius: 1.125rem;
    background: var(--color-paper);
    color: var(--color-ink);
    text-align: left;
    cursor: pointer;
  }
  .phone-list button:disabled {
    cursor: default;
  }
  .phone-list .current {
    box-shadow: 0 0 0 2px var(--color-ink);
  }
  .phone-list img,
  .phone-list .no-photo {
    width: 3rem;
    height: 3rem;
    border-radius: 0.75rem;
  }
  .phone-name {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .phone-name strong {
    overflow: hidden;
    font-weight: 650;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .phone-name small {
    color: var(--color-muted);
    font-size: 0.75rem;
  }
  .phone-name .reserve {
    color: #6b4b00;
  }
  .sheet-backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    background: rgb(23 21 15 / 45%);
    animation: fade 0.25s both;
  }
  .sheet {
    position: fixed;
    z-index: 61;
    right: 0.5rem;
    bottom: 0.5rem;
    left: 0.5rem;
    display: grid;
    gap: 0.875rem;
    max-height: calc(100dvh - 2rem);
    overflow-y: auto;
    padding: 0.625rem 1.125rem 1.125rem;
    border-radius: 1.875rem;
    background: var(--color-paper);
    box-shadow: 0 -0.625rem 2.5rem rgb(23 21 15 / 25%);
    animation: rise 0.45s cubic-bezier(0.16, 1, 0.3, 1) both;
  }
  .grip {
    justify-self: center;
    width: 2.75rem;
    height: 0.3125rem;
    border-radius: var(--radius-pill);
    background: #e2dbc8;
  }
  .sheet-head {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .sheet-head img {
    width: 3rem;
    height: 3rem;
    border-radius: 0.75rem;
  }
  .sheet-head div {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .sheet-head h2 {
    margin: 0;
    font-size: 1.0625rem;
    font-weight: 800;
  }
  .sheet-head small {
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .sheet-close {
    display: grid;
    place-items: center;
    width: 2.5rem;
    height: 2.5rem;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--color-sand);
    color: var(--color-ink);
    cursor: pointer;
  }
  .sheet .editor-body {
    padding: 0;
    box-shadow: none;
  }
  .sheet .reasons {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
  @keyframes rise {
    from {
      translate: 0 100%;
    }
  }
  @media (max-width: 47.99rem) {
    .cards {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.5rem;
    }
    .wh-card {
      gap: 0.75rem;
      padding: 0.875rem;
    }
    .wh-total b {
      font-size: 1.375rem;
    }
    .wh-hex {
      display: none;
    }
    .add-tile {
      min-height: 6rem;
    }
  }
  /* На телефоне склад выбирают вкладкой над списком. */
  .phone-hidden {
    display: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .sheet,
    .sheet-backdrop {
      animation: none;
    }
  }
</style>
