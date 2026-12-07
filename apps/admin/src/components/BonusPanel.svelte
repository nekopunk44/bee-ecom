<script lang="ts">
  import { onMount } from 'svelte';
  import type { components } from '@bee/api-client';
  import { api, errorText } from '../lib/catalog';
  import Icon from './Icon.svelte';
  /*
   * Бонусные баллы: слева как баллы приходят, справа как их тратят и когда они
   * сгорают. Ниже — ручная правка баланса для извинений и возвратов.
   */
  type Settings = components['schemas']['AdminBonus'];
  type Customer = components['schemas']['BonusCustomer'];
  let { onExpired }: { onExpired: () => void } = $props();

  let settings = $state<Settings | null>(null);
  let busy = $state(false);
  let error = $state('');
  let notice = $state('');
  // Ручная правка.
  let query = $state('');
  let found = $state<Customer[]>([]);
  let searched = $state(false);
  let chosen = $state<Customer | null>(null);
  let points = $state(50);
  let reason = $state('');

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

  onMount(async () => {
    settings = await call(() =>
      api.GET('/api/v1/admin/loyalty/bonus', {
        signal: AbortSignal.timeout(10000),
      }),
    );
  });

  async function save(event?: SubmitEvent) {
    event?.preventDefault();
    if (!settings) return;
    const saved = await call(() =>
      api.PUT('/api/v1/admin/loyalty/bonus', {
        body: settings!,
        signal: AbortSignal.timeout(10000),
      }),
    );
    if (saved) {
      settings = saved;
      notice = saved.enabled
        ? 'Правила баллов сохранены.'
        : 'Баллы выключены: покупатели их не получают и не тратят.';
    }
  }

  async function search(event: SubmitEvent) {
    event.preventDefault();
    chosen = null;
    const result = await call(() =>
      api.GET('/api/v1/admin/loyalty/customers', {
        params: { query: { q: query.trim() } },
        signal: AbortSignal.timeout(10000),
      }),
    );
    found = result ?? [];
    searched = true;
  }

  async function adjust(sign: 1 | -1) {
    if (!chosen) return;
    const who = chosen;
    const result = await call(() =>
      api.POST('/api/v1/admin/loyalty/customers/{id}/points', {
        params: { path: { id: who.id } },
        body: { points: sign * points, reason: reason.trim() },
        signal: AbortSignal.timeout(10000),
      }),
    );
    if (result) {
      notice = `${sign > 0 ? 'Начислено' : 'Списано'} ${points} баллов. Теперь у покупателя ${result.balance}.`;
      chosen = { ...who, balance: result.balance };
      found = found.map((c) => (c.id === who.id ? chosen! : c));
      reason = '';
    }
  }
  const pointsWord = (n: number) =>
    n % 10 === 1 && n % 100 !== 11
      ? 'балл'
      : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)
        ? 'балла'
        : 'баллов';
</script>

{#if error}<p role="alert" class="message error">{error}</p>{/if}
{#if notice}<p role="status" class="message">{notice}</p>{/if}

{#if settings}
  <form class="card rules" onsubmit={save} aria-labelledby="bonus-title">
    <div class="card-head">
      <div>
        <h2 id="bonus-title">Бонусные баллы</h2>
        <span>1 балл = 1 лей. Баллы приходят за полученные заказы.</span>
      </div>
      <span class="switch-line">
        <span id="bonus-on">{settings.enabled ? 'Включены' : 'Выключены'}</span>
        <button
          type="button"
          role="switch"
          aria-checked={settings.enabled}
          aria-labelledby="bonus-on"
          onclick={() => settings && (settings.enabled = !settings.enabled)}
          ><span></span></button
        >
      </span>
    </div>
    <div class="columns">
      <section aria-labelledby="earn-title">
        <h3 id="earn-title">Начисление</h3>
        <div class="pair">
          <label class="field"
            >Начислять с заказа<span class="unit-input"
              ><input
                type="number"
                min="0"
                max="50"
                required
                bind:value={settings.earnPercent}
              /><span>%</span></span
            ></label
          >
          <label class="field"
            >За регистрацию<span class="unit-input"
              ><input
                type="number"
                min="0"
                max="100000"
                required
                bind:value={settings.signupPoints}
              /><span>баллов</span></span
            ></label
          >
        </div>
        <label class="check">
          <input type="checkbox" bind:checked={settings.excludePaid} />
          <span class="hex-box" aria-hidden="true"
            ><svg viewBox="0 0 30 34"
              ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"></polygon><path
                d="M9.5 17.5l3.8 3.8 7.2-7.6"
              ></path></svg
            ></span
          >
          <span class="check-text">
            <strong>Не начислять на сумму, оплаченную баллами</strong>
            <small>Так баллы не копятся сами из себя.</small>
          </span>
        </label>
      </section>
      <section aria-labelledby="spend-title">
        <h3 id="spend-title">Списание и срок</h3>
        <label class="field"
          >Оплатить баллами до<span class="unit-input"
            ><input
              type="number"
              min="0"
              max="100"
              required
              bind:value={settings.payPercent}
            /><span>% заказа</span></span
          ></label
        >
        <label class="field"
          >Сгорают через<span class="unit-input"
            ><input
              type="number"
              min="0"
              max="120"
              required
              bind:value={settings.expireMonths}
            /><span>мес.</span></span
          ><small>0 — баллы не сгорают.</small></label
        >
      </section>
    </div>
    <div class="save-row">
      <button class="save" disabled={busy}
        ><Icon name="check" size={18} />Сохранить</button
      >
    </div>
  </form>

  <!-- Ручная правка баланса: для извинений и возвратов. -->
  <section class="card manual" aria-labelledby="manual-title">
    <div>
      <h2 id="manual-title">Начислить или списать вручную</h2>
      <span
        >Например, извиниться за задержку доставки или вернуть баллы после
        отмены заказа.</span
      >
    </div>
    <form class="find" role="search" onsubmit={search}>
      <Icon name="search" size={18} />
      <input
        bind:value={query}
        type="search"
        maxlength="120"
        required
        placeholder="Почта или телефон покупателя"
        aria-label="Покупатель"
      />
      <button class="ghost" disabled={busy}>Найти</button>
    </form>
    {#if found.length}
      <ul class="people" aria-label="Найденные покупатели">
        {#each found as person (person.id)}
          <li>
            <button
              type="button"
              aria-pressed={chosen?.id === person.id}
              onclick={() => (chosen = person)}
            >
              <span class="who">
                <strong>{person.name ?? person.email}</strong>
                <small
                  >{[person.name ? person.email : '', person.phone]
                    .filter(Boolean)
                    .join(', ')}</small
                >
              </span>
              <b>{person.balance} {pointsWord(person.balance)}</b>
            </button>
          </li>
        {/each}
      </ul>
    {:else if searched && !busy}
      <p class="muted">Таких покупателей нет. Проверьте почту или телефон.</p>
    {/if}
    {#if chosen}
      <div class="adjust">
        <div class="field">
          <span id="manual-amount">Баллы</span>
          <div class="stepper" role="group" aria-labelledby="manual-amount">
            <button
              type="button"
              aria-label="Меньше"
              onclick={() => (points = Math.max(10, points - 10))}>−</button
            >
            <span aria-live="polite">{points}</span>
            <button
              type="button"
              aria-label="Больше"
              onclick={() => (points = Math.min(100000, points + 10))}>+</button
            >
          </div>
        </div>
        <label class="field reason"
          >Причина, её увидит покупатель<input
            bind:value={reason}
            maxlength="200"
            placeholder="Извините за задержку заказа"
          /></label
        >
        <div class="actions">
          <button
            class="save"
            type="button"
            disabled={busy || !reason.trim()}
            onclick={() => adjust(1)}
            ><Icon name="plus" size={18} />Начислить {points}</button
          >
          <button
            class="take"
            type="button"
            disabled={busy || !reason.trim() || chosen.balance < points}
            onclick={() => adjust(-1)}>Списать {points}</button
          >
        </div>
      </div>
    {/if}
  </section>
{/if}

<style>
  .message {
    margin: 0 0 1rem;
  }
  .card {
    display: grid;
    /* Одна колонка по ширине карточки: иначе длинная строка внутри растягивала её за край телефона. */
    grid-template-columns: minmax(0, 1fr);
    gap: 1rem;
    margin-bottom: 1.1rem;
    padding: 1.25rem 1.5rem 1.5rem;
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
  }
  .card-head > div,
  .manual > div:first-child {
    display: grid;
    gap: 0.125rem;
  }
  h2 {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 750;
  }
  h3 {
    margin: 0;
    font-size: 0.75rem;
    font-weight: 800;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .card-head span,
  .manual > div:first-child span,
  .muted {
    color: var(--color-muted);
    font-size: 0.875rem;
  }
  .switch-line {
    display: inline-flex;
    align-items: center;
    gap: 0.625rem;
    font-weight: 700;
  }
  [role='switch'] {
    position: relative;
    width: 3.125rem;
    height: 1.875rem;
    padding: 0;
    border: 0;
    border-radius: var(--radius-pill);
    background: #d9d2c0;
    cursor: pointer;
    transition: background-color 0.25s;
  }
  [role='switch'] span {
    position: absolute;
    top: 0.1875rem;
    left: 0.1875rem;
    width: 1.5rem;
    height: 1.5rem;
    border-radius: 50%;
    background: #ffffff;
    box-shadow: 0 2px 6px rgb(23 21 15 / 25%);
    transition: translate 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  [role='switch'][aria-checked='true'] {
    background: var(--color-ink);
  }
  [role='switch'][aria-checked='true'] span {
    translate: 1.25rem 0;
  }
  .columns {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr));
    gap: 1rem;
  }
  .columns section {
    display: grid;
    align-content: start;
    gap: 0.75rem;
    padding: 1rem 1.125rem;
    border-radius: 1.125rem;
    background: #faf8f1;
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
  .field small {
    color: var(--color-muted);
    font-weight: 450;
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
    white-space: nowrap;
  }
  .check {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: 0.625rem;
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
    width: 1.625rem;
    height: 1.8125rem;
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
  .check-text {
    display: grid;
  }
  .check-text strong {
    font-size: 0.875rem;
    font-weight: 650;
  }
  .check-text small {
    color: var(--color-muted);
    font-size: 0.75rem;
  }
  .save-row {
    display: flex;
    justify-content: flex-end;
  }
  .save,
  .take {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    min-height: 2.875rem;
    padding: 0 1.5rem;
    border: 0;
    border-radius: var(--radius-pill);
    font-size: 0.9375rem;
    font-weight: 750;
    cursor: pointer;
  }
  .save {
    background: var(--color-ink);
    color: #ffffff;
  }
  .save :global(svg) {
    color: var(--color-honey);
  }
  .take {
    background: #fbe9e7;
    color: #8f1c13;
  }
  .save:disabled,
  .take:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .find {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    min-height: 2.875rem;
    padding: 0 0.375rem 0 1rem;
    border: 1px solid #e2dbc8;
    border-radius: var(--radius-pill);
    color: var(--color-muted);
  }
  .find input {
    flex: 1;
    min-width: 0;
    min-height: 0;
    padding: 0;
    border: 0;
    background: transparent;
    box-shadow: none;
    outline: none;
  }
  .ghost {
    min-height: 2.25rem;
    padding: 0 1rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--color-ink);
    color: #ffffff;
    font-size: 0.875rem;
    font-weight: 700;
    cursor: pointer;
  }
  .people {
    display: grid;
    gap: 0.375rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .people button {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    padding: 0.625rem 0.875rem;
    border: 0;
    border-radius: 1rem;
    background: #faf8f1;
    color: var(--color-ink);
    text-align: left;
    cursor: pointer;
  }
  .people [aria-pressed='true'] {
    background: var(--color-paper);
    box-shadow: 0 0 0 2px var(--color-ink);
  }
  .who {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .who small {
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .people b {
    font-family: var(--font-display);
    white-space: nowrap;
  }
  .adjust {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 0.75rem;
  }
  .stepper {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    min-width: 11rem;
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
  .stepper > span {
    font-family: var(--font-display);
    font-size: 1.25rem;
    font-weight: 800;
  }
  .reason {
    flex: 1 1 16rem;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  @media (max-width: 47.99rem) {
    .card {
      padding: 1rem;
    }
    .actions,
    .actions button {
      flex: 1 1 100%;
    }
  }
</style>
