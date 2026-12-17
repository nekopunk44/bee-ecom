<script lang="ts">
  import { fly } from 'svelte/transition';
  import { backOut } from 'svelte/easing';
  import { addMany } from '../lib/cart';
  import { flyToCart } from '../lib/motion';
  import { signIn } from '../lib/sign-in';
  import type { Locale } from '../i18n';
  let {
    lines,
    locale,
  }: { lines: { variantId: string; quantity: number }[]; locale: Locale } =
    $props();
  const copy = {
    ru: {
      add: 'Положить весь набор в корзину',
      added: 'Набор в корзине',
      cart: 'Открыть корзину',
      failed: 'Не удалось добавить набор. Попробуйте ещё раз.',
      limit:
        'В корзине уже много этих товаров: больше ста штук одной позиции не положить.',
    },
    ro: {
      add: 'Pune tot setul în coș',
      added: 'Setul e în coș',
      cart: 'Deschide coșul',
      failed: 'Setul nu a fost adăugat. Încearcă din nou.',
      limit:
        'Coșul are deja multe din aceste produse: nu se pot pune peste o sută de bucăți dintr-o poziție.',
    },
  }[locale];
  let busy = $state(false);
  let done = $state(false);
  let error = $state('');
  let button = $state<HTMLButtonElement>();

  async function add() {
    busy = true;
    error = '';
    const result = await addMany(lines, locale);
    busy = false;
    if (result === 'added') {
      done = true;
      if (button) flyToCart(button);
      return;
    }
    // Гость входит поверх страницы, и набор добавляется сразу после входа.
    if (result === 'login') {
      if (await signIn(button)) await add();
      return;
    }
    error = result === 'limit' ? copy.limit : copy.failed;
  }
</script>

<div class="kit-action">
  {#if done}
    <p class="done" role="status">
      <svg
        class="check"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg
      >{copy.added}
    </p>
    <a
      class="button honey"
      href={`/${locale}/cart/`}
      in:fly={{ y: 10, duration: 320, easing: backOut }}>{copy.cart}</a
    >
  {:else}
    <button
      class="button honey"
      class:busy
      onclick={add}
      disabled={busy}
      bind:this={button}>{copy.add}</button
    >
  {/if}
  {#if error}<p role="alert">{error}</p>{/if}
</div>

<style>
  .kit-action {
    display: grid;
    gap: var(--space-sm);
  }
  .button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    width: 100%;
    min-height: 3.5rem;
    font-size: 1.0625rem;
    text-align: center;
  }
  .check path {
    fill: none;
    stroke: currentcolor;
    stroke-width: 2.6;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-dasharray: 24;
    animation: draw 420ms var(--ease-out) 120ms both;
  }
  @keyframes draw {
    from {
      stroke-dashoffset: 24;
    }
  }
  .busy {
    animation: pending 900ms var(--ease-in-out) infinite;
  }
  @keyframes pending {
    50% {
      opacity: 0.7;
      transform: scale(0.985);
    }
  }
  p {
    margin: 0;
    color: var(--color-danger);
    font-weight: 600;
  }
  .done {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    color: var(--color-success);
  }
</style>
