<script lang="ts">
  import { onMount } from 'svelte';
  import { createApiClient, type components } from '@bee/api-client';
  import type { Locale } from '../i18n';
  import { onSession, signIn } from '../lib/sign-in';
  import { formatMoney } from '../lib/money';
  /*
   * Оплата заказа. Пока банк не подключён, это тестовая страница: покупатель
   * «платит» или отказывается, а заказ ведёт себя как при настоящей оплате —
   * ждёт, позволяет попробовать ещё раз и отменяется, если время вышло.
   */
  let { locale, orderId }: { locale: Locale; orderId: string } = $props();
  type Order = components['schemas']['Order'];
  const api = createApiClient();
  const copy = {
    ru: {
      loading: 'Загружаем оплату…',
      signIn: 'Войдите в аккаунт, чтобы оплатить заказ.',
      account: 'Войти',
      missing: 'Такого заказа нет среди ваших заказов.',
      failed: 'Не удалось загрузить оплату. Попробуйте ещё раз.',
      retry: 'Повторить',
      title: (number: string) => `Заказ ${number}`,
      test: 'Тестовая оплата: деньги не списываются. Так страница банка будет выглядеть, когда его подключат.',
      amount: 'К оплате',
      noDelivery: 'Доставку оплатите при получении.',
      until: (time: string) => `Оплатите до ${time}, иначе заказ отменится.`,
      pay: (sum: string) => `Оплатить ${sum}`,
      refuse: 'Отказаться',
      paid: 'Заказ оплачен. Спасибо!',
      refused: 'Оплата не прошла. Можно попробовать ещё раз, пока заказ ждёт.',
      again: 'Попробовать ещё раз',
      expired:
        'Время на оплату вышло, заказ отменён. Товары можно заказать снова.',
      refunded: 'Деньги за этот заказ возвращены.',
      onDelivery: 'Этот заказ оплачивается при получении.',
      toOrder: 'К заказу',
      busy: 'Подождите…',
      error: 'Не получилось. Попробуйте ещё раз.',
    },
    ro: {
      loading: 'Se încarcă plata…',
      signIn: 'Conectați-vă la cont pentru a plăti comanda.',
      account: 'Conectare',
      missing: 'Această comandă nu se află printre comenzile dvs.',
      failed: 'Plata nu s-a putut încărca. Încercați din nou.',
      retry: 'Reîncearcă',
      title: (number: string) => `Comanda ${number}`,
      test: 'Plată de test: banii nu se retrag. Așa va arăta pagina băncii după conectare.',
      amount: 'De plată',
      noDelivery: 'Livrarea o achitați la primire.',
      until: (time: string) =>
        `Achitați până la ${time}, altfel comanda se anulează.`,
      pay: (sum: string) => `Achită ${sum}`,
      refuse: 'Refuz',
      paid: 'Comanda este achitată. Mulțumim!',
      refused:
        'Plata nu a reușit. Puteți încerca din nou cât timp comanda așteaptă.',
      again: 'Încearcă din nou',
      expired:
        'Timpul de plată a expirat, comanda este anulată. Produsele pot fi comandate din nou.',
      refunded: 'Banii pentru această comandă au fost returnați.',
      onDelivery: 'Această comandă se achită la primire.',
      toOrder: 'La comandă',
      busy: 'Așteptați…',
      error: 'Nu a reușit. Încercați din nou.',
    },
  }[locale];

  let order = $state<Order | null>(null);
  let loading = $state(true);
  let error = $state('');
  let authRequired = $state(false);
  let missing = $state(false);
  let busy = $state(false);
  const time = new Intl.DateTimeFormat(locale === 'ro' ? 'ro-MD' : 'ru-MD', {
    hour: '2-digit',
    minute: '2-digit',
  });

  async function load() {
    loading = true;
    error = '';
    authRequired = false;
    missing = false;
    try {
      const result = await api.GET('/api/v1/orders/{orderId}', {
        params: { path: { orderId } },
        signal: AbortSignal.timeout(10000),
      });
      if (result.error) {
        authRequired = result.response.status === 401;
        missing = result.response.status === 404;
        error = authRequired || missing ? '' : copy.failed;
      } else order = result.data;
    } catch {
      error = copy.failed;
    } finally {
      loading = false;
    }
  }
  onMount(() => {
    void load();
    return onSession((signedIn) => {
      if (signedIn && authRequired) void load();
    });
  });

  async function decide(outcome: 'paid' | 'failed') {
    busy = true;
    error = '';
    try {
      const result = await api.POST('/api/v1/orders/{orderId}/payment/test', {
        params: { path: { orderId } },
        body: { outcome },
        signal: AbortSignal.timeout(10000),
      });
      if (result.error) {
        error = copy.error;
        await load();
      } else order = result.data;
    } catch {
      error = copy.error;
    } finally {
      busy = false;
    }
  }
  async function again() {
    busy = true;
    error = '';
    try {
      const result = await api.POST('/api/v1/orders/{orderId}/payment/retry', {
        params: { path: { orderId } },
        signal: AbortSignal.timeout(10000),
      });
      if (result.error) {
        error = copy.error;
        await load();
      } else order = result.data;
    } catch {
      error = copy.error;
    } finally {
      busy = false;
    }
  }
</script>

<section class="payment" aria-busy={loading || busy}>
  {#if loading && !order}
    <p class="state">{copy.loading}</p>
  {:else if authRequired}
    <p class="state">{copy.signIn}</p>
    <button class="button" onclick={(event) => signIn(event.currentTarget)}
      >{copy.account}</button
    >
  {:else if missing}
    <p class="state">{copy.missing}</p>
  {:else if order && !order.payment}
    <p class="state">{copy.onDelivery}</p>
    <a class="button" href={`/${locale}/orders/${order.id}/`}>{copy.toOrder}</a>
  {:else if order && order.payment}
    {@const p = order.payment}
    <h2>{copy.title(order.number)}</h2>
    {#if p.status === 'pending'}
      <div class="card">
        <span class="chip"><span aria-hidden="true">●</span> bee pay</span>
        <p class="amount-label">{copy.amount}</p>
        <p class="amount">{formatMoney(locale, p.amountMinor)}</p>
        {#if !p.coversDelivery}<p class="hint">{copy.noDelivery}</p>{/if}
        <p class="hint">{copy.until(time.format(new Date(p.expiresAt)))}</p>
      </div>
      <p class="test" role="note">{copy.test}</p>
      <div class="actions">
        <button class="button" disabled={busy} onclick={() => decide('paid')}
          >{busy
            ? copy.busy
            : copy.pay(formatMoney(locale, p.amountMinor))}</button
        >
        <button
          class="quiet"
          type="button"
          disabled={busy}
          onclick={() => decide('failed')}>{copy.refuse}</button
        >
      </div>
    {:else}
      <p
        class="result"
        class:good={p.status === 'paid'}
        role="status"
        aria-live="polite"
      >
        {p.status === 'paid'
          ? copy.paid
          : p.status === 'failed'
            ? copy.refused
            : p.status === 'refunded'
              ? copy.refunded
              : copy.expired}
      </p>
      <div class="actions">
        {#if p.status === 'failed' && order.status === 'new'}
          <button class="button" disabled={busy} onclick={again}
            >{copy.again}</button
          >
        {/if}
        <a class="quiet" href={`/${locale}/orders/${order.id}/`}
          >{copy.toOrder}</a
        >
      </div>
    {/if}
  {/if}
  {#if error}
    <p class="error" role="alert">{error}</p>
    {#if !order}<button class="quiet" onclick={load}>{copy.retry}</button>{/if}
  {/if}
</section>

<style>
  .payment {
    display: grid;
    gap: var(--space-sm);
    max-width: 30rem;
    margin: 0 auto var(--space-2xl);
    padding-top: var(--space-lg);
  }
  h2 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1.5rem;
    letter-spacing: -0.03em;
  }
  /* Карта покупателя — графитовая, как оплата в стиле магазина. */
  .card {
    display: grid;
    gap: 0.25rem;
    padding: 1.5rem;
    border-radius: 1.5rem;
    background: var(--color-night, #17150f);
    color: #ffffff;
    box-shadow: 0 1.25rem 2.5rem rgb(23 21 15 / 22%);
  }
  .chip {
    justify-self: start;
    margin-bottom: 1rem;
    padding: 0.25rem 0.75rem;
    border-radius: 999px;
    background: rgb(255 255 255 / 12%);
    color: var(--color-honey);
    font-weight: 800;
  }
  .amount-label,
  .hint {
    margin: 0;
    color: #bdb5a0;
    font-size: 0.875rem;
  }
  .amount {
    margin: 0 0 0.5rem;
    font-family: var(--font-display);
    font-size: 2.25rem;
    letter-spacing: -0.03em;
  }
  .test {
    margin: 0;
    padding: 0.75rem 1rem;
    border-radius: 1rem;
    background: var(--color-honey-soft);
    color: #4b3a00;
    font-size: 0.875rem;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
  }
  .button {
    flex: 1 1 auto;
    min-height: 3.25rem;
    padding: 0 1.5rem;
    border: 0;
    border-radius: 999px;
    background: var(--color-ink);
    color: #ffffff;
    font: inherit;
    font-weight: 800;
    text-align: center;
    text-decoration: none;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .button:disabled {
    opacity: 0.6;
  }
  .quiet {
    min-height: 3rem;
    padding: 0 1rem;
    border: 0;
    background: transparent;
    color: var(--color-ink);
    font: inherit;
    font-weight: 650;
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .state,
  .result {
    margin: 0;
    font-size: 1.0625rem;
  }
  .result {
    padding: 1rem 1.25rem;
    border-radius: 1rem;
    background: var(--color-paper);
  }
  .result.good {
    background: var(--color-honey-soft);
    font-weight: 700;
  }
  .error {
    margin: 0;
    color: var(--color-danger);
  }
</style>
