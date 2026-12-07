<script lang="ts">
  import { onMount } from 'svelte';
  import type { components } from '@bee/api-client';
  import { api, errorText } from '../lib/catalog';
  import Icon from './Icon.svelte';
  /*
   * Акции: скидка на категорию, бренд или отдельные товары на время. Строка — что и
   * когда, раскрывается правкой под собой: слева название и на что, справа скидка и
   * срок. Ниже отдельная карточка — как акция сочетается с уровнем, промокодом и баллами.
   */
  type Sale = components['schemas']['AdminSale'];
  type Draft = components['schemas']['SaleDraft'];
  type Rules = components['schemas']['SaleRules'];
  type Scope = Draft['scope'];
  type Choice = { id: string; name: string };
  let { onExpired }: { onExpired: () => void } = $props();

  let sales = $state<Sale[]>([]);
  let rules = $state<Rules>({
    saleWithLevel: 'max',
    promoOnSale: false,
    bonusOnSale: true,
  });
  let open = $state(''); // id раскрытой акции или «new»
  let draft = $state<Draft>(blank());
  let chosen = $state<Choice[]>([]); // что акция охватывает, с названиями для плашек
  let percentText = $state('10');
  let search = $state('');
  let categories = $state<Choice[]>([]);
  let brands = $state<Choice[]>([]);
  let found = $state<Choice[]>([]); // товары по поиску
  let busy = $state(false);
  let error = $state('');
  let notice = $state('');
  const day = new Intl.DateTimeFormat('ru-MD', {
    day: 'numeric',
    month: 'long',
  });
  const statusLabel = {
    live: 'Идёт',
    soon: 'Запланирована',
    done: 'Закончилась',
  } as const;
  const scopeLabel = {
    category: 'Категория',
    brand: 'Бренд',
    products: 'Отдельные товары',
  } as const;

  function blank(): Draft {
    return {
      nameRu: '',
      nameRo: '',
      discountPercent: 10,
      scope: 'category',
      targets: [],
      startsOn: new Date().toISOString().slice(0, 10),
      endsOn: null,
      showOldPrice: true,
    };
  }
  const date = (iso: string) => day.format(new Date(`${iso}T00:00:00`));
  function what(sale: Sale) {
    const names = sale.targets.map((t) => t.name);
    const shown =
      names.length > 2
        ? `${names.slice(0, 2).join(', ')} и ещё ${names.length - 2}`
        : names.map((n) => `«${n}»`).join(', ');
    return sale.scope === 'products'
      ? `${names.length} ${names.length === 1 ? 'товар' : names.length < 5 ? 'товара' : 'товаров'}`
      : `${scopeLabel[sale.scope]} ${shown}`;
  }
  function when(sale: Sale) {
    if (sale.status === 'done')
      return sale.endsOn ? `закончилась ${date(sale.endsOn)}` : 'закончилась';
    if (!sale.endsOn) return `с ${date(sale.startsOn)}, без срока`;
    return `${date(sale.startsOn)} – ${date(sale.endsOn)}`;
  }

  async function call<T>(
    request: () => Promise<{
      data?: T;
      error?: { error: { code: string } };
      response: Response;
    }>,
  ) {
    busy = true;
    error = '';
    notice = '';
    try {
      const result = await request();
      if (result.response.status === 401) {
        onExpired();
        return null;
      }
      if (result.error) {
        error = errorText(result.error.error.code);
        return null;
      }
      return result.data ?? null;
    } catch {
      error = errorText();
      return null;
    } finally {
      busy = false;
    }
  }
  async function load() {
    const data = await call(() =>
      api.GET('/api/v1/admin/loyalty/sales', {
        signal: AbortSignal.timeout(10000),
      }),
    );
    if (data) {
      sales = data.sales;
      rules = data.rules;
    }
  }
  async function loadReferences() {
    const meta = await call(() =>
      api.GET('/api/v1/catalog/metadata', {
        params: { query: { locale: 'ru' } },
        signal: AbortSignal.timeout(10000),
      }),
    );
    if (!meta) return;
    categories = meta.categories.map((c) => ({ id: c.id, name: c.name }));
    brands = meta.brands.map((b) => ({ id: b.id, name: b.name }));
  }
  onMount(() => {
    void load();
    void loadReferences();
  });

  function toggle(sale: Sale | null) {
    error = '';
    notice = '';
    const next = sale ? sale.id : 'new';
    if (open === next) {
      open = '';
      return;
    }
    open = next;
    search = '';
    found = [];
    if (sale) {
      draft = {
        nameRu: sale.nameRu,
        nameRo: sale.nameRo,
        discountPercent: sale.discountPercent,
        scope: sale.scope,
        targets: sale.targets.map((t) => t.id),
        startsOn: sale.startsOn,
        endsOn: sale.endsOn,
        showOldPrice: sale.showOldPrice,
      };
      chosen = [...sale.targets];
    } else {
      draft = blank();
      chosen = [];
    }
    percentText = String(draft.discountPercent);
  }
  function setScope(scope: Scope) {
    if (draft.scope === scope) return;
    draft.scope = scope;
    chosen = [];
    search = '';
    found = [];
  }
  // Что можно добавить: категории и бренды из справочника, товары — поиском.
  const options = $derived.by(() => {
    const taken = new Set(chosen.map((c) => c.id));
    const query = search.trim().toLowerCase();
    const pool =
      draft.scope === 'category'
        ? categories
        : draft.scope === 'brand'
          ? brands
          : found;
    return pool
      .filter((o) => !taken.has(o.id))
      .filter((o) => !query || o.name.toLowerCase().includes(query))
      .slice(0, 8);
  });
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearch() {
    if (draft.scope !== 'products') return;
    clearTimeout(searchTimer);
    const query = search.trim();
    if (query.length < 2) {
      found = [];
      return;
    }
    searchTimer = setTimeout(async () => {
      const page = await api
        .GET('/api/v1/admin/products', {
          params: { query: { locale: 'ru', q: query, page: 1, limit: 8 } },
          signal: AbortSignal.timeout(10000),
        })
        .catch(() => null);
      found =
        page?.data?.items.map((p) => ({
          id: p.id,
          name: p.translations.ru?.name ?? p.slug,
        })) ?? [];
    }, 250);
  }
  const add = (choice: Choice) => {
    chosen = [...chosen, choice];
    search = '';
  };
  const remove = (id: string) => (chosen = chosen.filter((c) => c.id !== id));

  // Сколько дней идёт акция — подсказка под датами.
  const length = $derived.by(() => {
    if (!draft.endsOn) return 'Без даты «по» акция идёт, пока её не завершат.';
    const days =
      Math.round(
        (Date.parse(draft.endsOn) - Date.parse(draft.startsOn)) / 86400000,
      ) + 1;
    if (days < 1) return 'Дата «по» раньше даты «с».';
    const word =
      days % 10 === 1 && days % 100 !== 11
        ? 'день'
        : [2, 3, 4].includes(days % 10) && ![12, 13, 14].includes(days % 100)
          ? 'дня'
          : 'дней';
    return `${days} ${word}`;
  });

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!chosen.length) {
      error = 'Выберите, на что действует акция.';
      return;
    }
    const body: Draft = {
      ...draft,
      nameRu: draft.nameRu.trim(),
      nameRo: draft.nameRo.trim(),
      discountPercent: Math.round(Number(percentText)) || 0,
      targets: chosen.map((c) => c.id),
      endsOn: draft.endsOn || null,
    };
    const isNew = open === 'new';
    const saved = await call(() =>
      isNew
        ? api.POST('/api/v1/admin/loyalty/sales', {
            body,
            signal: AbortSignal.timeout(10000),
          })
        : api.PUT('/api/v1/admin/loyalty/sales/{id}', {
            params: { path: { id: open } },
            body,
            signal: AbortSignal.timeout(10000),
          }),
    );
    if (!saved) return;
    open = '';
    await load();
    notice = isNew
      ? `Акция «${saved.nameRu}» добавлена.`
      : `Акция «${saved.nameRu}» сохранена.`;
  }

  async function secondary(sale: Sale) {
    const done =
      sale.status === 'live'
        ? await call(() =>
            api.POST('/api/v1/admin/loyalty/sales/{id}/stop', {
              params: { path: { id: sale.id } },
              signal: AbortSignal.timeout(10000),
            }),
          )
        : await call(() =>
            api.DELETE('/api/v1/admin/loyalty/sales/{id}', {
              params: { path: { id: sale.id } },
              signal: AbortSignal.timeout(10000),
            }),
          );
    if (!done) return;
    open = '';
    await load();
    notice = `Акция «${sale.nameRu}» ${sale.status === 'live' ? 'завершена' : 'удалена'}.`;
  }

  async function saveRules(next: Partial<Rules>) {
    const saved = await call(() =>
      api.PUT('/api/v1/admin/loyalty/sale-rules', {
        body: { ...rules, ...next },
        signal: AbortSignal.timeout(10000),
      }),
    );
    if (saved) rules = saved;
  }
</script>

{#snippet editor(sale: Sale | null)}
  <form class="editor" onsubmit={save}>
    <div class="halves">
      <div class="half">
        <div class="pair">
          <label class="field"
            >Название по-русски<input
              required
              maxlength="80"
              bind:value={draft.nameRu}
            /></label
          >
          <label class="field"
            >По-румынски<input
              required
              maxlength="80"
              bind:value={draft.nameRo}
            /></label
          >
        </div>
        <small class="hint">Название видят покупатели рядом с ценой.</small>
        <div class="field">
          <span id="scope-label">На что</span>
          <div class="scope" role="radiogroup" aria-labelledby="scope-label">
            {#each Object.entries(scopeLabel) as [scope, label] (scope)}
              <button
                type="button"
                role="radio"
                aria-checked={draft.scope === scope}
                onclick={() => setScope(scope as Scope)}>{label}</button
              >
            {/each}
          </div>
        </div>
        <div class="targets">
          {#each chosen as choice (choice.id)}
            <span class="target"
              >{choice.name}<button
                type="button"
                aria-label={`Убрать ${choice.name}`}
                onclick={() => remove(choice.id)}
                ><Icon name="close" size={14} /></button
              ></span
            >
          {/each}
          <input
            class="target-search"
            type="search"
            aria-label={draft.scope === 'category'
              ? 'Найти категорию'
              : draft.scope === 'brand'
                ? 'Найти бренд'
                : 'Найти товар'}
            placeholder={chosen.length ? 'Добавить' : 'Найти и выбрать'}
            bind:value={search}
            oninput={onSearch}
          />
        </div>
        {#if options.length && (search || draft.scope !== 'products')}
          <ul class="options" aria-label="Можно добавить">
            {#each options as option (option.id)}
              <li>
                <button type="button" onclick={() => add(option)}
                  ><Icon name="plus" size={14} />{option.name}</button
                >
              </li>
            {/each}
          </ul>
        {/if}
      </div>
      <div class="half">
        <label class="field"
          >Скидка<span class="unit-input"
            ><input
              inputmode="numeric"
              required
              bind:value={percentText}
            /><span>%</span></span
          ></label
        >
        <div class="pair">
          <label class="field"
            >С<input type="date" required bind:value={draft.startsOn} /></label
          >
          <label class="field"
            >По<input
              type="date"
              value={draft.endsOn ?? ''}
              oninput={(event) =>
                (draft.endsOn = event.currentTarget.value || null)}
            /></label
          >
        </div>
        <small class="hint">{length}</small>
        <label class="check">
          <input type="checkbox" bind:checked={draft.showOldPrice} />
          <span class="hex-box" aria-hidden="true"
            ><svg viewBox="0 0 30 34"
              ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"></polygon><path
                d="M9.5 17.5l3.8 3.8 7.2-7.6"
              ></path></svg
            ></span
          >
          Показывать на витрине старую цену зачёркнутой
        </label>
      </div>
    </div>
    <div class="buttons">
      {#if sale && sale.status !== 'done'}
        <button
          class="quiet"
          type="button"
          disabled={busy || (sale.status === 'soon' && sale.sold > 0)}
          onclick={() => secondary(sale)}
          >{sale.status === 'live' ? 'Завершить досрочно' : 'Удалить'}</button
        >
      {/if}
      <button class="save" disabled={busy}
        ><Icon name="check" size={18} />{!sale
          ? 'Добавить акцию'
          : sale.status === 'done'
            ? 'Запустить снова'
            : 'Сохранить'}</button
      >
    </div>
  </form>
{/snippet}

{#if error}<p role="alert" class="message error">{error}</p>{/if}
{#if notice}<p role="status" class="message">{notice}</p>{/if}

<section class="card" aria-labelledby="sales-title">
  <div class="card-head">
    <div>
      <h2 id="sales-title">Акции</h2>
      <span
        >Скидка на категорию, бренд или отдельные товары на время. На витрине
        старая цена зачёркнута.</span
      >
    </div>
    <button
      class="ghost"
      type="button"
      aria-expanded={open === 'new'}
      onclick={() => toggle(null)}
      ><Icon name={open === 'new' ? 'close' : 'plus'} size={16} />{open ===
      'new'
        ? 'Отмена'
        : 'Новая акция'}</button
    >
  </div>
  {#if open === 'new'}
    <div class="new-box">{@render editor(null)}</div>
  {/if}
  {#if sales.length}
    <ul>
      {#each sales as sale (sale.id)}
        {@const isOpen = open === sale.id}
        <li class:open={isOpen}>
          <button
            class="row"
            type="button"
            aria-expanded={isOpen}
            onclick={() => toggle(sale)}
          >
            <span class="chip" class:done={sale.status === 'done'}
              >−{sale.discountPercent}%</span
            >
            <span class="names">
              <strong>{sale.nameRu}</strong>
              <small>{what(sale)}, {when(sale)}</small>
            </span>
            <span class="status {sale.status}">{statusLabel[sale.status]}</span>
            <span class="chev" aria-hidden="true"
              ><Icon name="arrow" size={18} /></span
            >
          </button>
          {#if isOpen}
            <div class="open-box">{@render editor(sale)}</div>
          {/if}
        </li>
      {/each}
    </ul>
  {:else if open !== 'new' && !busy}
    <p class="empty">
      Акций пока нет. Добавьте первую — например, скидку на подкормку перед
      зимовкой.
    </p>
  {/if}
</section>

<section class="card rules" aria-labelledby="rules-title">
  <div class="card-head">
    <div>
      <h2 id="rules-title">Как скидки сочетаются</h2>
      <span>Правило одно для всех акций магазина.</span>
    </div>
  </div>
  <div class="rule">
    <span id="level-rule">Акция и скидка уровня</span>
    <div class="scope" role="radiogroup" aria-labelledby="level-rule">
      {#each [['max', 'Большая из двух'], ['both', 'Обе сразу']] as const as [value, label] (value)}
        <button
          type="button"
          role="radio"
          aria-checked={rules.saleWithLevel === value}
          disabled={busy}
          onclick={() => saveRules({ saleWithLevel: value })}>{label}</button
        >
      {/each}
    </div>
  </div>
  {#each [['promoOnSale', 'Промокод действует и на товары по акции'], ['bonusOnSale', 'Начислять баллы за товары по акции']] as const as [key, label] (key)}
    <label class="check rule-check">
      <input
        type="checkbox"
        checked={rules[key]}
        disabled={busy}
        onchange={(event) => saveRules({ [key]: event.currentTarget.checked })}
      />
      <span class="hex-box" aria-hidden="true"
        ><svg viewBox="0 0 30 34"
          ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"></polygon><path
            d="M9.5 17.5l3.8 3.8 7.2-7.6"
          ></path></svg
        ></span
      >
      {label}
    </label>
  {/each}
  <p class="rule-note">
    Баллами покупатель оплачивает то, что осталось после всех скидок.
  </p>
</section>

<style>
  .message {
    margin: 0 0 1rem;
  }
  .card {
    overflow: hidden;
    border-radius: var(--radius-md);
    background: var(--color-paper);
    box-shadow:
      0 1px 0 rgb(23 21 15 / 4%),
      0 0.875rem 2.5rem rgb(23 21 15 / 5%);
  }
  .card-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 1.25rem 1.5rem 1rem;
    border-bottom: 1px solid #efe9da;
  }
  .card-head div {
    display: grid;
    gap: 0.125rem;
  }
  h2 {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 750;
  }
  .card-head span,
  .empty {
    color: var(--color-muted);
    font-size: 0.875rem;
  }
  .empty {
    margin: 0;
    padding: 1.5rem;
  }
  .ghost {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    min-height: 2.5rem;
    padding: 0 1rem;
    border: 1px solid #e2dbc8;
    border-radius: var(--radius-pill);
    background: var(--color-paper);
    color: var(--color-ink);
    font-size: 0.875rem;
    font-weight: 700;
    cursor: pointer;
  }
  ul {
    margin: 0;
    padding: 0.5rem;
    list-style: none;
  }
  li {
    border-radius: 1rem;
    transition: background-color 0.25s;
  }
  li.open {
    background: #fbf9f3;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    width: 100%;
    padding: 0.75rem;
    border: 0;
    border-radius: 1rem;
    background: transparent;
    color: var(--color-ink);
    text-align: left;
    cursor: pointer;
  }
  .row:hover {
    background: #faf8f1;
  }
  .chip {
    flex: none;
    min-width: 6.5rem;
    padding: 0.375rem 0.75rem;
    border: 2px dashed var(--color-honey);
    border-radius: 0.75rem;
    background: #fffaeb;
    font-family: var(--font-display);
    font-size: 0.875rem;
    font-weight: 800;
    letter-spacing: 0.02em;
    text-align: center;
  }
  .chip.done {
    border-color: #cfc6ae;
    background: #faf8f1;
    color: #8a8270;
  }
  .names {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .names strong {
    font-weight: 750;
  }
  .names small {
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .status {
    padding: 0.1875rem 0.625rem;
    border-radius: var(--radius-pill);
    font-size: 0.75rem;
    font-weight: 750;
    white-space: nowrap;
  }
  .status.live {
    background: var(--color-honey-soft);
    color: #4b3a00;
  }
  .status.soon {
    background: #efe9da;
    color: #3d3829;
  }
  .status.done {
    background: var(--color-sand);
    color: var(--color-muted);
  }
  .chev {
    display: grid;
    flex: none;
    place-items: center;
    width: 2.25rem;
    height: 2.25rem;
    border-radius: 50%;
    background: var(--color-sand);
    rotate: 90deg;
    transition:
      rotate 0.3s cubic-bezier(0.34, 1.56, 0.64, 1),
      background-color 0.25s,
      color 0.25s;
  }
  .row[aria-expanded='true'] .chev {
    background: var(--color-ink);
    color: var(--color-honey);
    rotate: -90deg;
  }
  .open-box {
    padding: 0 0.75rem 0.875rem;
  }
  .new-box {
    padding: 1rem 1.25rem 0.5rem;
    border-bottom: 1px solid #efe9da;
  }
  .editor {
    display: grid;
    gap: 1rem;
    padding: 1rem 1.125rem;
    border-radius: 1.125rem;
    background: var(--color-paper);
    box-shadow: inset 0 0 0 1px #efe9da;
  }
  .halves {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr));
    gap: 1rem 1.5rem;
  }
  .half {
    display: grid;
    align-content: start;
    gap: 0.75rem;
  }
  .pair {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.75rem;
  }
  .field {
    display: grid;
    gap: 0.3rem;
    font-size: 0.8125rem;
    font-weight: 650;
  }
  .unit-input {
    display: flex;
    align-items: center;
    overflow: hidden;
    border: 2px solid var(--color-line);
    border-radius: 0.875rem;
    background: var(--color-paper);
  }
  .unit-input input {
    flex: 1;
    min-width: 0;
    border: 0;
    border-radius: 0;
    font-weight: 700;
  }
  .unit-input span {
    padding: 0 0.75rem 0 0.25rem;
    color: var(--color-muted);
    font-weight: 600;
  }
  .hint {
    color: var(--color-muted);
    font-size: 0.75rem;
  }
  .check {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.625rem;
    font-size: 0.875rem;
    font-weight: 650;
    cursor: pointer;
  }
  .check input {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    opacity: 0;
  }
  .hex-box svg {
    width: 1.5rem;
    height: 1.6875rem;
  }
  .hex-box polygon {
    fill: #ffffff;
    stroke: #cfc6ae;
    stroke-width: 2.4;
    transition:
      fill 0.2s,
      stroke 0.2s;
  }
  .hex-box path {
    fill: none;
    stroke: transparent;
    stroke-width: 3;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .check input:checked + .hex-box polygon {
    fill: var(--color-ink);
    stroke: var(--color-ink);
  }
  .check input:checked + .hex-box path {
    stroke: var(--color-honey);
  }
  .check input:focus-visible + .hex-box polygon {
    stroke: var(--color-honey);
    stroke-width: 3.2;
  }
  .buttons {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.5rem;
    padding-top: 0.75rem;
    border-top: 1px solid #f3eee2;
  }
  .save,
  .quiet {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    min-height: 2.875rem;
    padding: 0 1.5rem;
    border-radius: var(--radius-pill);
    font-size: 0.9375rem;
    font-weight: 750;
    cursor: pointer;
  }
  .save {
    border: 0;
    background: var(--color-ink);
    color: #ffffff;
  }
  .save :global(svg) {
    color: var(--color-honey);
  }
  .quiet {
    border: 1px solid #e2dbc8;
    background: var(--color-paper);
    color: var(--color-ink);
  }
  .save:disabled,
  .quiet:disabled {
    opacity: 0.5;
  }
  /* На что действует акция и правило сочетания — переключатель из частей. */
  .scope {
    display: grid;
    grid-auto-columns: minmax(0, 1fr);
    grid-auto-flow: column;
    gap: 0.125rem;
    padding: 0.1875rem;
    border-radius: var(--radius-pill);
    background: var(--color-sand);
  }
  .scope button {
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
  }
  .scope [aria-checked='true'] {
    background: var(--color-ink);
    color: #ffffff;
  }
  /* Выбранное — плашками в поле, как категории в редакторе товара. */
  .targets {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.375rem;
    min-height: 2.75rem;
    padding: 0.375rem;
    border: 1px solid var(--color-line);
    border-radius: 0.875rem;
    background: var(--color-paper);
  }
  .target {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.25rem 0.25rem 0.25rem 0.625rem;
    border-radius: var(--radius-pill);
    background: var(--color-honey-soft);
    font-size: 0.875rem;
    font-weight: 650;
  }
  .target button {
    display: inline-flex;
    padding: 0.2rem;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  .target-search {
    flex: 1;
    min-width: 8rem;
    border: 0;
    outline: none;
    background: transparent;
    font: inherit;
  }
  .options {
    display: grid;
    gap: 0.125rem;
    margin: 0;
    padding: 0.375rem;
    border-radius: 0.875rem;
    background: var(--color-sand);
    list-style: none;
  }
  .options button {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
    padding: 0.5rem 0.625rem;
    border: 0;
    border-radius: 0.625rem;
    background: transparent;
    color: var(--color-ink);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .options button:hover {
    background: var(--color-paper);
  }
  .rules {
    margin-top: 1.1rem;
  }
  .rule {
    display: grid;
    gap: 0.5rem;
    padding: 1rem 1.5rem 0.5rem;
    font-weight: 700;
  }
  .rule .scope {
    max-width: 26rem;
  }
  .rule-check {
    padding: 0.5rem 1.5rem;
  }
  .rule-note {
    margin: 0;
    padding: 0.5rem 1.5rem 1.25rem;
    color: var(--color-muted);
    font-size: 0.875rem;
  }
  @media (max-width: 47.99rem) {
    .card {
      overflow: visible;
      border-radius: 0;
      background: transparent;
      box-shadow: none;
    }
    .card-head {
      padding: 0 0 0.75rem;
      border: 0;
    }
    .card-head span {
      display: none;
    }
    ul {
      display: grid;
      gap: 0.5rem;
      padding: 0;
    }
    li {
      background: var(--color-paper);
    }
    .row {
      flex-wrap: wrap;
    }
    .names {
      flex-basis: calc(100% - 9rem);
    }
    .open-box {
      padding: 0 0.625rem 0.625rem;
    }
    .new-box {
      padding: 0 0 0.75rem;
      border: 0;
    }
    .buttons button {
      flex: 1 1 100%;
    }
    .rule,
    .rule-check,
    .rule-note {
      padding-right: 0;
      padding-left: 0;
    }
    .scope button {
      font-size: 0.8125rem;
    }
  }
</style>
