<script lang="ts">
  import { onMount } from 'svelte';
  import type { components } from '@bee/api-client';
  import { api, errorText } from '../lib/catalog';
  import Icon from './Icon.svelte';
  /*
   * Промокоды: строка — код, что даёт и когда; раскрывается правкой под собой.
   * Слева код и скидка, справа срок и условия, внизу пример расчёта и кнопки.
   */
  type Promo = components['schemas']['AdminPromo'];
  type Draft = components['schemas']['PromoDraft'];
  let { onExpired }: { onExpired: () => void } = $props();

  let promos = $state<Promo[]>([]);
  let open = $state(''); // id раскрытого кода или «new»
  let draft = $state<Draft>(blank());
  // Поля ввода в леях и штуках — строками, чтобы не мешать набору.
  let valueText = $state('10');
  let minText = $state('');
  let perText = $state('1');
  let busy = $state(false);
  let error = $state('');
  let notice = $state('');
  const money = new Intl.NumberFormat('ru-MD', { maximumFractionDigits: 0 });
  const day = new Intl.DateTimeFormat('ru-MD', {
    day: 'numeric',
    month: 'long',
  });
  const statusLabel = {
    live: 'Действует',
    soon: 'Запланирован',
    done: 'Закончился',
  } as const;

  function blank(): Draft {
    return {
      code: '',
      kind: 'percent',
      value: 10,
      minOrderMinor: 0,
      perCustomer: 1,
      firstOrderOnly: false,
      withLevel: true,
      startsOn: new Date().toISOString().slice(0, 10),
      endsOn: null,
    };
  }
  const lei = (minor: number) => `${money.format(minor / 100)} L`;
  const off = (p: Draft) =>
    p.kind === 'percent' ? `−${p.value}%` : `−${lei(p.value)}`;
  const title = (p: Draft) =>
    p.firstOrderOnly
      ? `${off(p)} на первый заказ`
      : p.minOrderMinor
        ? `${off(p)} на заказ от ${lei(p.minOrderMinor)}`
        : `${off(p)} на весь заказ`;
  const date = (iso: string) => day.format(new Date(`${iso}T00:00:00`));
  function sub(p: Promo) {
    const when =
      p.status === 'done'
        ? `Закончился${p.endsOn ? ` ${date(p.endsOn)}` : ''}`
        : p.status === 'soon'
          ? `С ${date(p.startsOn)}${p.endsOn ? ` по ${date(p.endsOn)}` : ''}`
          : p.endsOn
            ? `До ${date(p.endsOn)}`
            : 'Без срока';
    return `${when}, ${p.withLevel ? 'вместе со скидкой уровня' : 'без скидки уровня'}`;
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
    promos =
      (await call(() =>
        api.GET('/api/v1/admin/loyalty/promos', {
          signal: AbortSignal.timeout(10000),
        }),
      )) ?? promos;
  }
  onMount(() => void load());

  function toggle(promo: Promo | null) {
    error = '';
    notice = '';
    const next = promo ? promo.id : 'new';
    if (open === next) {
      open = '';
      return;
    }
    open = next;
    const {
      id: _,
      status: __,
      uses: ___,
      ...fields
    } = promo ?? {
      ...blank(),
      id: '',
      status: 'live' as const,
      uses: 0,
    };
    draft = fields;
    valueText = String(
      fields.kind === 'percent' ? fields.value : fields.value / 100,
    );
    minText = fields.minOrderMinor ? String(fields.minOrderMinor / 100) : '';
    perText = fields.perCustomer ? String(fields.perCustomer) : '';
  }
  // Пример расчёта: заказ на порог кода или на 1 000 L.
  const example = $derived.by(() => {
    const value = Number(valueText.replace(',', '.')) || 0;
    const base = Math.max(
      (Number(minText.replace(/\s/g, '')) || 0) * 100,
      100000,
    );
    const cut =
      draft.kind === 'percent'
        ? Math.round((base * value) / 100)
        : Math.min(value * 100, base);
    return { base, cut, total: base - cut };
  });

  async function save(event: SubmitEvent) {
    event.preventDefault();
    const value = Number(valueText.replace(',', '.'));
    const body: Draft = {
      ...draft,
      code: draft.code.trim().toUpperCase(),
      value:
        draft.kind === 'percent' ? Math.round(value) : Math.round(value * 100),
      minOrderMinor:
        Math.round(
          Number(minText.replace(/\s/g, '').replace(',', '.')) * 100,
        ) || 0,
      perCustomer: perText.trim() ? Math.round(Number(perText)) : null,
      endsOn: draft.endsOn || null,
    };
    const isNew = open === 'new';
    const saved = await call(() =>
      isNew
        ? api.POST('/api/v1/admin/loyalty/promos', {
            body,
            signal: AbortSignal.timeout(10000),
          })
        : api.PUT('/api/v1/admin/loyalty/promos/{id}', {
            params: { path: { id: open } },
            body,
            signal: AbortSignal.timeout(10000),
          }),
    );
    if (!saved) return;
    open = '';
    await load();
    // Список перезагружен — сообщение показываем после него.
    notice = isNew
      ? `Промокод ${saved.code} добавлен.`
      : `Промокод ${saved.code} сохранён.`;
  }

  async function secondary(promo: Promo) {
    const done =
      promo.status === 'live'
        ? await call(() =>
            api.POST('/api/v1/admin/loyalty/promos/{id}/stop', {
              params: { path: { id: promo.id } },
              signal: AbortSignal.timeout(10000),
            }),
          )
        : await call(() =>
            api.DELETE('/api/v1/admin/loyalty/promos/{id}', {
              params: { path: { id: promo.id } },
              signal: AbortSignal.timeout(10000),
            }),
          );
    if (!done) return;
    open = '';
    await load();
    notice = `Промокод ${promo.code} ${promo.status === 'live' ? 'остановлен' : 'удалён'}.`;
  }
</script>

{#snippet editor(promo: Promo | null)}
  <form class="editor" onsubmit={save}>
    <div class="halves">
      <div class="half">
        <label class="field"
          >Код<input
            class="code-input"
            required
            maxlength="24"
            pattern="[A-Za-z0-9][A-Za-z0-9\-]{'{2,23}'}"
            bind:value={draft.code}
          /></label
        >
        <div class="field">
          <span id="kind-label">Скидка</span>
          <div class="value-row">
            <div class="kind" role="radiogroup" aria-label="Тип скидки">
              {#each [['percent', '%'], ['amount', 'L']] as const as [kind, sign] (kind)}
                <button
                  type="button"
                  role="radio"
                  aria-checked={draft.kind === kind}
                  aria-label={kind === 'percent' ? 'Процент' : 'Сумма в леях'}
                  onclick={() => {
                    if (draft.kind === kind) return;
                    draft.kind = kind;
                    valueText = kind === 'percent' ? '10' : '100';
                  }}>{sign}</button
                >
              {/each}
            </div>
            <input
              aria-labelledby="kind-label"
              inputmode="numeric"
              required
              bind:value={valueText}
            />
          </div>
        </div>
        <div class="pair">
          <label class="field"
            >Заказ от<span class="unit-input"
              ><input
                inputmode="numeric"
                placeholder="0"
                bind:value={minText}
              /><span>L</span></span
            ></label
          >
          <label class="field"
            >Раз на покупателя<input
              inputmode="numeric"
              placeholder="Без ограничения"
              bind:value={perText}
            /></label
          >
        </div>
      </div>
      <div class="half">
        <div class="pair">
          <label class="field"
            >Действует с<input
              type="date"
              required
              bind:value={draft.startsOn}
            /></label
          >
          <label class="field"
            >по<input
              type="date"
              value={draft.endsOn ?? ''}
              oninput={(event) =>
                (draft.endsOn = event.currentTarget.value || null)}
            /></label
          >
        </div>
        <small class="hint">Без даты «по» код действует без срока.</small>
        {#each [['firstOrderOnly', 'Только на первый заказ'], ['withLevel', 'Вместе со скидкой уровня']] as const as [key, label] (key)}
          <label class="check">
            <input type="checkbox" bind:checked={draft[key]} />
            <span class="hex-box" aria-hidden="true"
              ><svg viewBox="0 0 30 34"
                ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"
                ></polygon><path d="M9.5 17.5l3.8 3.8 7.2-7.6"></path></svg
              ></span
            >
            {label}
          </label>
        {/each}
        <p class="example">
          Заказ на {lei(example.base)}: <b>−{lei(example.cut)}</b>, к оплате {lei(
            example.total,
          )}.
          {draft.withLevel
            ? 'Скидка уровня тоже останется.'
            : 'Скидка уровня с этим кодом не действует.'}
        </p>
      </div>
    </div>
    <div class="buttons">
      {#if promo && promo.status !== 'done'}
        <button
          class="quiet"
          type="button"
          disabled={busy || (promo.status === 'soon' && promo.uses > 0)}
          onclick={() => secondary(promo)}
          >{promo.status === 'live' ? 'Остановить' : 'Удалить'}</button
        >
      {/if}
      <button class="save" disabled={busy}
        ><Icon name="check" size={18} />{!promo
          ? 'Добавить промокод'
          : promo.status === 'done'
            ? 'Запустить снова'
            : 'Сохранить'}</button
      >
    </div>
  </form>
{/snippet}

{#if error}<p role="alert" class="message error">{error}</p>{/if}
{#if notice}<p role="status" class="message">{notice}</p>{/if}

<section class="card" aria-labelledby="promo-title">
  <div class="card-head">
    <div>
      <h2 id="promo-title">Промокоды</h2>
      <span>Покупатель вводит код при оформлении заказа.</span>
    </div>
    <button
      class="ghost"
      type="button"
      aria-expanded={open === 'new'}
      onclick={() => toggle(null)}
      ><Icon name={open === 'new' ? 'close' : 'plus'} size={16} />{open ===
      'new'
        ? 'Отмена'
        : 'Новый промокод'}</button
    >
  </div>
  {#if open === 'new'}
    <div class="new-box">{@render editor(null)}</div>
  {/if}
  {#if promos.length}
    <ul>
      {#each promos as promo (promo.id)}
        {@const isOpen = open === promo.id}
        <li class:open={isOpen}>
          <button
            class="row"
            type="button"
            aria-expanded={isOpen}
            onclick={() => toggle(promo)}
          >
            <span class="chip" class:done={promo.status === 'done'}
              >{promo.code}</span
            >
            <span class="names">
              <strong>{title(promo)}</strong>
              <small>{sub(promo)}</small>
            </span>
            <span class="status {promo.status}"
              >{statusLabel[promo.status]}</span
            >
            <span class="chev" aria-hidden="true"
              ><Icon name="arrow" size={18} /></span
            >
          </button>
          {#if isOpen}
            <div class="open-box">{@render editor(promo)}</div>
          {/if}
        </li>
      {/each}
    </ul>
  {:else if open !== 'new' && !busy}
    <p class="empty">
      Промокодов пока нет. Добавьте первый — например, скидку на первый заказ
      после регистрации.
    </p>
  {/if}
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
  .code-input {
    font-family: var(--font-display);
    font-weight: 800;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .value-row {
    display: flex;
    gap: 0.5rem;
  }
  .value-row input {
    flex: 1;
    min-width: 0;
    font-weight: 700;
  }
  .kind {
    display: grid;
    grid-template-columns: repeat(2, 2.5rem);
    gap: 0.125rem;
    padding: 0.1875rem;
    border-radius: var(--radius-pill);
    background: var(--color-sand);
  }
  .kind button {
    border: 0;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--color-ink);
    font-weight: 800;
    cursor: pointer;
  }
  .kind [aria-checked='true'] {
    background: var(--color-ink);
    color: #ffffff;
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
  .example {
    margin: 0;
    padding: 0.75rem 0.875rem;
    border-radius: 0.875rem;
    background: #fffaeb;
    color: #4b3a00;
    font-size: 0.8125rem;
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
  }
</style>
