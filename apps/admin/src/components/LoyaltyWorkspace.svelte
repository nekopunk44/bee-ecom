<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import type { components } from '@bee/api-client';
  import { api, errorText } from '../lib/catalog';
  import Icon from './Icon.svelte';
  import BonusPanel from './BonusPanel.svelte';
  import PromoPanel from './PromoPanel.svelte';
  import SalesPanel from './SalesPanel.svelte';
  /*
   * Лояльность, первая вкладка — уровни покупателей: лестница от новичка вверх,
   * строка раскрывает правку под собой. Справа видно, как уровень покажется
   * покупателю. Скидку уровня база закрепляет на заказе при оформлении.
   */
  type Loyalty = components['schemas']['AdminLoyalty'];
  type Level = Loyalty['levels'][number];
  type Draft = {
    nameRu: string;
    nameRo: string;
    threshold: string;
    discountPercent: number;
  };
  let { onExpired, tools }: { onExpired: () => void; tools?: Snippet } =
    $props();

  let tab = $state<'levels' | 'bonus' | 'promo' | 'sales'>('levels');
  let data = $state<Loyalty>({ period: 'all', levels: [] });
  let open = $state(''); // id раскрытого уровня или «new»
  let draft = $state<Draft>(blank());
  let busy = $state(false);
  let loading = $state(false);
  let error = $state('');
  let notice = $state('');
  const money = new Intl.NumberFormat('ru-MD', { maximumFractionDigits: 0 });
  // Цвет соты растёт вместе с уровнем: от песка до графита.
  const tones = ['sand', 'soft', 'honey', 'ink'] as const;
  const tone = (index: number, count: number) =>
    tones[
      count <= 1 ? 0 : Math.round((index / (count - 1)) * (tones.length - 1))
    ] ?? 'sand';

  function blank(): Draft {
    return { nameRu: '', nameRo: '', threshold: '', discountPercent: 3 };
  }
  const current = $derived(data.levels.find((level) => level.id === open));
  const isBase = $derived(current?.thresholdMinor === 0);
  // Для превью: уровень, который правится, и следующий за ним.
  const previewIndex = $derived(
    Math.max(
      0,
      data.levels.findIndex((level) => level.id === open),
    ),
  );
  const previewLevel = $derived(
    open === 'new' ? null : (data.levels[previewIndex] ?? null),
  );
  const nextLevel = $derived(
    open === 'new' ? null : (data.levels[previewIndex + 1] ?? null),
  );

  async function load() {
    loading = true;
    try {
      const result = await api.GET('/api/v1/admin/loyalty', {
        signal: AbortSignal.timeout(10000),
      });
      if (result.response.status === 401) {
        onExpired();
        return;
      }
      if (result.data) data = result.data;
      else error = errorText(result.error?.error.code);
    } catch {
      error = errorText();
    } finally {
      loading = false;
    }
  }
  onMount(() => void load());

  function toggle(level: Level | null) {
    error = '';
    notice = '';
    if (!level) {
      open = open === 'new' ? '' : 'new';
      draft = blank();
      return;
    }
    open = open === level.id ? '' : level.id;
    draft = {
      nameRu: level.nameRu,
      nameRo: level.nameRo,
      threshold: String(level.thresholdMinor / 100),
      discountPercent: level.discountPercent,
    };
  }
  const sub = (level: Level) =>
    level.thresholdMinor === 0
      ? 'Сразу после регистрации'
      : `От ${money.format(level.thresholdMinor / 100)} L покупок`;
  const off = (percent: number) => (percent ? `−${percent}%` : 'Нет');

  async function save(event: SubmitEvent) {
    event.preventDefault();
    const threshold = Number(
      draft.threshold.replace(/\s/g, '').replace(',', '.'),
    );
    if (!Number.isFinite(threshold) || threshold < 0) {
      error = 'Порог — сумма в леях, например 5000.';
      return;
    }
    const body = {
      nameRu: draft.nameRu.trim(),
      nameRo: draft.nameRo.trim(),
      thresholdMinor: Math.round(threshold * 100),
      discountPercent: draft.discountPercent,
    };
    busy = true;
    error = '';
    notice = '';
    try {
      const result =
        open === 'new'
          ? await api.POST('/api/v1/admin/loyalty/levels', {
              body,
              signal: AbortSignal.timeout(10000),
            })
          : await api.PUT('/api/v1/admin/loyalty/levels/{id}', {
              params: { path: { id: open } },
              body,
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
      notice =
        open === 'new'
          ? `Уровень «${body.nameRu}» добавлен.`
          : `Уровень «${body.nameRu}» сохранён.`;
      open = '';
      await load();
    } catch {
      error = errorText();
    } finally {
      busy = false;
    }
  }

  async function remove(level: Level) {
    busy = true;
    error = '';
    notice = '';
    try {
      const result = await api.DELETE('/api/v1/admin/loyalty/levels/{id}', {
        params: { path: { id: level.id } },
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
      notice = `Уровень «${level.nameRu}» удалён.`;
      open = '';
      await load();
    } catch {
      error = errorText();
    } finally {
      busy = false;
    }
  }

  async function period(value: 'all' | 'year') {
    if (value === data.period || busy) return;
    busy = true;
    error = '';
    notice = '';
    try {
      const result = await api.PUT('/api/v1/admin/loyalty/period', {
        body: { period: value },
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
      data = result.data;
      notice =
        value === 'all'
          ? 'Покупки считаются за всё время.'
          : 'Покупки считаются за последние 12 месяцев.';
    } catch {
      error = errorText();
    } finally {
      busy = false;
    }
  }
</script>

{#snippet editor(level: Level | null)}
  <form class="editor" onsubmit={save}>
    <div class="fields">
      <label class="field"
        >Название по-русски<input
          required
          maxlength="60"
          bind:value={draft.nameRu}
        /></label
      >
      <label class="field"
        >Название по-румынски<input
          required
          maxlength="60"
          bind:value={draft.nameRo}
        /></label
      >
    </div>
    <div class="fields">
      <label class="field"
        >Сумма покупок от<span class="unit-input"
          ><input
            required
            inputmode="numeric"
            disabled={level?.thresholdMinor === 0}
            bind:value={draft.threshold}
          /><span>L</span></span
        ></label
      >
      <div class="field">
        <span id="percent-label">Скидка на весь заказ</span>
        <div class="stepper" role="group" aria-labelledby="percent-label">
          <button
            type="button"
            aria-label="Меньше"
            onclick={() =>
              (draft.discountPercent = Math.max(0, draft.discountPercent - 1))}
            >−</button
          >
          <span aria-live="polite">{draft.discountPercent}%</span>
          <button
            type="button"
            aria-label="Больше"
            onclick={() =>
              (draft.discountPercent = Math.min(50, draft.discountPercent + 1))}
            >+</button
          >
        </div>
      </div>
    </div>
    <div class="save-row">
      <p>
        {level?.thresholdMinor === 0
          ? 'С этого уровня начинают все покупатели, порог у него всегда 0.'
          : 'Покупатель перейдёт на уровень после заказа, с которым сумма полученных покупок достигнет порога.'}
      </p>
      {#if level && level.thresholdMinor !== 0}
        <button
          class="delete"
          type="button"
          disabled={busy}
          onclick={() => remove(level)}>Удалить</button
        >
      {/if}
      <button class="save" disabled={busy}
        ><Icon name="check" size={18} />{level
          ? 'Сохранить'
          : 'Добавить уровень'}</button
      >
    </div>
  </form>
{/snippet}

<header class="head">
  <h1>Лояльность</h1>
  <div class="tabs" role="tablist" aria-label="Раздел лояльности">
    {#each [['levels', 'Уровни'], ['bonus', 'Бонусы'], ['promo', 'Промокоды'], ['sales', 'Акции']] as const as [value, label] (value)}
      <button
        type="button"
        role="tab"
        aria-selected={tab === value}
        onclick={() => {
          tab = value;
          error = '';
          notice = '';
        }}>{label}</button
      >
    {/each}
  </div>
  <span class="spacer"></span>
  {@render tools?.()}
</header>

{#if tab === 'bonus'}
  <BonusPanel {onExpired} />
{:else if tab === 'promo'}
  <PromoPanel {onExpired} />
{:else if tab === 'sales'}
  <SalesPanel {onExpired} />
{:else}
  {#if error}<p role="alert" class="message error">{error}</p>{/if}
  {#if notice}<p role="status" class="message">{notice}</p>{/if}

  <div class="columns">
    <section class="levels" aria-labelledby="levels-title" aria-busy={loading}>
      <div class="levels-head">
        <div>
          <h2 id="levels-title">Уровни покупателей</h2>
          <span
            >Чем больше покупатель купил, тем выше уровень и скидка на весь
            заказ.</span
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
            : 'Новый уровень'}</button
        >
      </div>

      {#if open === 'new'}
        <div class="new-box">{@render editor(null)}</div>
      {/if}

      <ol>
        {#each data.levels as level, index (level.id)}
          {@const isOpen = open === level.id}
          <li class:open={isOpen}>
            <button
              class="row"
              type="button"
              aria-expanded={isOpen}
              onclick={() => toggle(level)}
            >
              <span
                class="hex {tone(index, data.levels.length)}"
                aria-hidden="true"
                ><svg viewBox="0 0 30 34"
                  ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"
                  ></polygon></svg
                ><b>{index + 1}</b></span
              >
              <span class="names">
                <strong>{level.nameRu}</strong>
                <small>{sub(level)}</small>
              </span>
              <span class="off">{off(level.discountPercent)}</span>
              <span class="chev" aria-hidden="true"
                ><Icon name="arrow" size={18} /></span
              >
            </button>
            {#if isOpen}
              <div class="open-box">{@render editor(level)}</div>
            {/if}
          </li>
        {/each}
      </ol>

      <div class="period">
        <span id="period-label">Сумму покупок считаем</span>
        <div class="segmented" role="radiogroup" aria-labelledby="period-label">
          {#each [['all', 'За всё время'], ['year', 'За 12 месяцев']] as const as [value, label] (value)}
            <button
              type="button"
              role="radio"
              aria-checked={data.period === value}
              disabled={busy}
              onclick={() => period(value)}>{label}</button
            >
          {/each}
        </div>
        <small
          >Учитываем только полученные заказы. Отменённые не считаются.</small
        >
      </div>
    </section>

    <!-- Как уровень видит покупатель. -->
    <section class="preview" aria-labelledby="preview-title">
      <h2 id="preview-title">Так уровень видит покупатель</h2>
      {#if previewLevel}
        {@const shown = previewLevel.id === open ? draft : null}
        <div class="me">
          <span
            class="hex big {tone(previewIndex, data.levels.length)}"
            aria-hidden="true"
            ><svg viewBox="0 0 30 34"
              ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"></polygon></svg
            ><b>{previewIndex + 1}</b></span
          >
          <span class="me-text">
            <strong>{shown?.nameRu || previewLevel.nameRu}</strong>
            <span
              >{(shown?.discountPercent ?? previewLevel.discountPercent)
                ? `Скидка ${shown?.discountPercent ?? previewLevel.discountPercent}% на весь заказ`
                : 'Скидки пока нет'}</span
            >
          </span>
        </div>
        {#if nextLevel}
          <div class="progress">
            <span class="bar" aria-hidden="true"><span></span></span>
            <span
              >Ещё {money.format(
                (nextLevel.thresholdMinor - previewLevel.thresholdMinor) / 200,
              )} L покупок до уровня «{nextLevel.nameRu}»</span
            >
          </div>
        {:else}
          <p class="top">Самый высокий уровень.</p>
        {/if}
      {/if}
      <p class="hint">
        Скидка уровня видна при оформлении и закрепляется на заказе. Изменения
        уровней не трогают уже оформленные заказы.
      </p>
    </section>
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
  .spacer {
    flex: 1;
  }
  .tabs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.125rem;
    padding: 0.1875rem;
    border-radius: var(--radius-pill);
    background: #e9e3d3;
  }
  .tabs button {
    min-height: 2.375rem;
    padding: 0 1.25rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--color-ink);
    font-size: 0.875rem;
    font-weight: 700;
    cursor: pointer;
    transition:
      background-color 0.25s,
      color 0.25s;
  }
  .tabs [aria-selected='true'] {
    background: var(--color-ink);
    color: #ffffff;
  }
  .message {
    margin: 0 0 1rem;
  }
  .columns {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 1.1rem;
  }
  .levels,
  .preview {
    border-radius: var(--radius-md);
    background: var(--color-paper);
    box-shadow:
      0 1px 0 rgb(23 21 15 / 4%),
      0 0.875rem 2.5rem rgb(23 21 15 / 5%);
  }
  .levels {
    flex: 999 1 32rem;
    min-width: 0;
    overflow: hidden;
  }
  .levels-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 1.25rem 1.5rem 1rem;
    border-bottom: 1px solid #efe9da;
  }
  .levels-head div {
    display: grid;
    gap: 0.125rem;
  }
  h2 {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 750;
  }
  .levels-head span {
    color: var(--color-muted);
    font-size: 0.875rem;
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
  .ghost:hover {
    border-color: var(--color-ink);
  }
  ol {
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
    padding: 0.625rem 0.75rem;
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
  .hex {
    position: relative;
    display: grid;
    flex: none;
    place-items: center;
    width: 2.625rem;
    height: 2.9375rem;
  }
  .hex svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .hex b {
    position: relative;
    font-family: var(--font-display);
    font-size: 1rem;
  }
  .hex.sand polygon {
    fill: #efeae0;
  }
  .hex.sand b {
    color: var(--color-muted);
  }
  .hex.soft polygon {
    fill: var(--color-honey-soft);
  }
  .hex.soft b {
    color: #6b4b00;
  }
  .hex.honey polygon {
    fill: var(--color-honey);
  }
  .hex.honey b {
    color: var(--color-ink);
  }
  .hex.ink polygon {
    fill: var(--color-ink);
  }
  .hex.ink b {
    color: var(--color-honey);
  }
  .hex.big {
    width: 2.75rem;
    height: 3.125rem;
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
  .off {
    font-family: var(--font-display);
    font-size: 1.0625rem;
    font-weight: 800;
    letter-spacing: -0.03em;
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
    padding: 0 0.75rem 0.875rem 4.25rem;
  }
  .new-box {
    padding: 1rem 1.25rem 0.5rem;
    border-bottom: 1px solid #efe9da;
  }
  .editor {
    display: grid;
    gap: 0.875rem;
    padding: 1rem 1.125rem;
    border-radius: 1.125rem;
    background: var(--color-paper);
    box-shadow: inset 0 0 0 1px #efe9da;
  }
  .fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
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
  .stepper {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.25rem;
    border-radius: var(--radius-pill);
    background: var(--color-sand);
  }
  .stepper button {
    width: 2.5rem;
    height: 2.5rem;
    border: 0;
    border-radius: 50%;
    background: var(--color-paper);
    color: var(--color-ink);
    font-size: 1.25rem;
    font-weight: 700;
    cursor: pointer;
  }
  .stepper span {
    font-family: var(--font-display);
    font-size: 1.25rem;
    font-weight: 800;
  }
  .save-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
    padding-top: 0.75rem;
    border-top: 1px solid #f3eee2;
  }
  .save-row p {
    flex: 1 1 14rem;
    margin: 0;
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .save {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    min-height: 2.875rem;
    padding: 0 1.5rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--color-ink);
    color: #ffffff;
    font-size: 0.9375rem;
    font-weight: 750;
    cursor: pointer;
  }
  .save :global(svg) {
    color: var(--color-honey);
  }
  .save:disabled {
    opacity: 0.6;
  }
  .delete {
    min-height: 2.5rem;
    padding: 0 1rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: #fbe9e7;
    color: #8f1c13;
    font-size: 0.875rem;
    font-weight: 700;
    cursor: pointer;
  }
  .period {
    display: grid;
    gap: 0.5rem;
    margin: 0.5rem 1.25rem 1.25rem;
    padding: 1rem 1.125rem;
    border-radius: 1.125rem;
    background: #faf8f1;
  }
  .period > span {
    font-weight: 700;
  }
  .period small {
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .segmented {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.125rem;
    max-width: 24rem;
    padding: 0.1875rem;
    border-radius: var(--radius-pill);
    background: #e9e3d3;
  }
  .segmented button {
    min-height: 2.375rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--color-ink);
    font-size: 0.875rem;
    font-weight: 700;
    cursor: pointer;
    transition:
      background-color 0.25s,
      color 0.25s;
  }
  .segmented [aria-checked='true'] {
    background: var(--color-ink);
    color: #ffffff;
  }

  /* Превью на графите. */
  .preview {
    display: grid;
    flex: 1 1 18rem;
    gap: 0.875rem;
    min-width: 0;
    max-width: 24rem;
    padding: 1.25rem;
    background: var(--color-night);
    color: var(--color-night-text);
  }
  .preview h2 {
    color: var(--color-night-muted);
    font-size: 0.875rem;
    font-weight: 700;
  }
  .me {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .me-text {
    display: grid;
  }
  .me-text strong {
    color: #ffffff;
    font-family: var(--font-display);
    font-size: 1.125rem;
    font-weight: 800;
    letter-spacing: -0.03em;
  }
  .me-text span {
    font-size: 0.875rem;
  }
  .progress {
    display: grid;
    gap: 0.375rem;
    font-size: 0.8125rem;
  }
  .bar {
    height: 0.5rem;
    overflow: hidden;
    border-radius: var(--radius-pill);
    background: var(--color-night-raised);
  }
  .bar span {
    display: block;
    width: 50%;
    height: 100%;
    border-radius: var(--radius-pill);
    background: var(--color-honey);
  }
  .top,
  .hint {
    margin: 0;
    font-size: 0.8125rem;
  }
  .hint {
    color: var(--color-night-muted);
  }

  @media (max-width: 47.99rem) {
    .levels {
      overflow: visible;
      border-radius: 0;
      background: transparent;
      box-shadow: none;
    }
    .levels-head {
      padding: 0 0 0.75rem;
      border: 0;
    }
    .levels-head span {
      display: none;
    }
    ol {
      display: grid;
      gap: 0.5rem;
      padding: 0;
    }
    li {
      background: var(--color-paper);
    }
    .open-box {
      padding: 0 0.625rem 0.625rem;
    }
    .new-box {
      padding: 0 0 0.75rem;
      border: 0;
    }
    .period {
      margin: 0.75rem 0 0;
      background: var(--color-paper);
    }
    .preview {
      max-width: none;
    }
    .save-row .save {
      flex: 1 1 100%;
    }
  }
</style>
