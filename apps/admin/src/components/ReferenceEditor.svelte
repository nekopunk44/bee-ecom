<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import type { components } from '@bee/api-client';
  import { api, errorText } from '../lib/catalog';
  import Icon from './Icon.svelte';
  /*
   * Справочники: вкладка на каждый справочник, строки раскрывают правку прямо
   * под собой — как на складах. Справа видно, как это увидит покупатель.
   */
  type References = components['schemas']['AdminReferences'];
  type Kind = 'categories' | 'brands' | 'attributes';
  type Row = {
    key: string;
    slug: string;
    nameRu: string;
    nameRo: string;
    unit: string;
    products: number;
  };
  let { onExpired, tools }: { onExpired: () => void; tools?: Snippet } =
    $props();

  const info: Record<
    Kind,
    {
      tab: string;
      note: string;
      add: string;
      prefix: string;
      preview: string;
      previewNote: string;
      one: string;
    }
  > = {
    categories: {
      tab: 'Категории',
      note: 'Разделы каталога и фильтр на витрине.',
      add: 'Новая категория',
      prefix: '/catalog/?category=',
      preview: 'Так категории видят покупатели',
      previewNote: 'Фильтр каталога на витрине.',
      one: 'категории',
    },
    brands: {
      tab: 'Бренды',
      note: 'Производители. Бренд подписан на карточке товара и есть в фильтре.',
      add: 'Новый бренд',
      prefix: '/catalog/?brand=',
      preview: 'Так бренд видят покупатели',
      previewNote: 'Медовая плашка над названием товара.',
      one: 'бренде',
    },
    attributes: {
      tab: 'Характеристики',
      note: 'Свойства, по которым различаются варианты товара.',
      add: 'Новая характеристика',
      prefix: '',
      preview: 'Так характеристику видят покупатели',
      previewNote: 'Выбор варианта на странице товара.',
      one: 'характеристике',
    },
  };

  let data = $state<References>({ categories: [], brands: [], attributes: [] });
  let kind = $state<Kind>('categories');
  let open = $state(''); // ключ раскрытой строки; «new» — новая запись
  let draft = $state<Row>(blank());
  let busy = $state(false);
  let loading = $state(false);
  let error = $state('');
  let notice = $state('');

  function blank(): Row {
    return { key: '', slug: '', nameRu: '', nameRo: '', unit: '', products: 0 };
  }
  const rows = $derived.by((): Row[] =>
    kind === 'categories'
      ? data.categories.map((c) => ({
          key: c.id,
          slug: c.slug,
          nameRu: c.nameRu,
          nameRo: c.nameRo,
          unit: '',
          products: c.products,
        }))
      : kind === 'brands'
        ? data.brands.map((b) => ({
            key: b.id,
            slug: b.slug,
            nameRu: b.name,
            nameRo: '',
            unit: '',
            products: b.products,
          }))
        : data.attributes.map((a) => ({
            key: a.code,
            slug: a.code,
            nameRu: a.nameRu,
            nameRo: a.nameRo,
            unit: a.unit,
            products: a.products,
          })),
  );
  const current = $derived(rows.find((row) => row.key === open));

  async function load() {
    loading = true;
    try {
      const result = await api.GET('/api/v1/admin/references', {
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
  // На телефоне открытая запись — отдельный экран: меню снизу прячется, как в заказе.
  $effect(() => {
    if (!open) return;
    document.documentElement.toggleAttribute('data-ref-open', true);
    return () => document.documentElement.removeAttribute('data-ref-open');
  });

  function pick(next: Kind) {
    kind = next;
    open = '';
    error = '';
    notice = '';
  }
  function toggle(row: Row | null) {
    error = '';
    notice = '';
    if (!row) {
      open = open === 'new' ? '' : 'new';
      draft = blank();
      return;
    }
    open = open === row.key ? '' : row.key;
    draft = { ...row };
  }
  const plural = (n: number) =>
    `${n} ${
      n % 10 === 1 && n % 100 !== 11
        ? 'товар'
        : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)
          ? 'товара'
          : 'товаров'
    }`;
  const sub = (row: Row) =>
    kind === 'categories'
      ? row.nameRo
      : kind === 'brands'
        ? plural(row.products)
        : [row.nameRo, row.unit].filter(Boolean).join(', ');

  /** Тело запроса: у каждого справочника свои поля. */
  function body() {
    const nameRu = draft.nameRu.trim();
    const nameRo = draft.nameRo.trim();
    if (kind === 'brands') return { slug: draft.slug.trim(), name: nameRu };
    if (kind === 'categories')
      return { slug: draft.slug.trim(), nameRu, nameRo };
    return { nameRu, nameRo, unit: draft.unit.trim() };
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    error = '';
    notice = '';
    const name = draft.nameRu.trim();
    try {
      const result =
        open === 'new'
          ? await api.POST(`/api/v1/admin/${kind}`, {
              body:
                kind === 'attributes'
                  ? { ...body(), code: draft.slug.trim() }
                  : body(),
              signal: AbortSignal.timeout(10000),
            })
          : kind === 'attributes'
            ? await api.PUT('/api/v1/admin/attributes/{code}', {
                params: { path: { code: open } },
                body: body() as components['schemas']['AttributeUpdate'],
                signal: AbortSignal.timeout(10000),
              })
            : kind === 'brands'
              ? await api.PUT('/api/v1/admin/brands/{id}', {
                  params: { path: { id: open } },
                  body: body() as components['schemas']['BrandUpdate'],
                  signal: AbortSignal.timeout(10000),
                })
              : await api.PUT('/api/v1/admin/categories/{id}', {
                  params: { path: { id: open } },
                  body: body() as components['schemas']['CategoryUpdate'],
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
      notice = open === 'new' ? `«${name}» добавлено.` : `«${name}» сохранено.`;
      open = '';
      await load();
    } catch {
      error = errorText();
    } finally {
      busy = false;
    }
  }

  async function remove(row: Row) {
    busy = true;
    error = '';
    notice = '';
    try {
      const options = { signal: AbortSignal.timeout(10000) };
      const result =
        kind === 'attributes'
          ? await api.DELETE('/api/v1/admin/attributes/{code}', {
              params: { path: { code: row.key } },
              ...options,
            })
          : kind === 'brands'
            ? await api.DELETE('/api/v1/admin/brands/{id}', {
                params: { path: { id: row.key } },
                ...options,
              })
            : await api.DELETE('/api/v1/admin/categories/{id}', {
                params: { path: { id: row.key } },
                ...options,
              });
      if (result.response.status === 401) {
        onExpired();
        return;
      }
      if (result.error) {
        error = errorText(result.error.error.code);
        return;
      }
      notice = `«${row.nameRu}» удалено.`;
      open = '';
      await load();
    } catch {
      error = errorText();
    } finally {
      busy = false;
    }
  }
</script>

{#snippet editor(row: Row | null)}
  <form class="editor" onsubmit={save}>
    <div class="fields">
      {#if !row && kind === 'attributes'}
        <label class="field"
          >Код латиницей<input
            required
            bind:value={draft.slug}
            maxlength="40"
            pattern="[a-z][a-z0-9_]{'{0,39}'}"
            placeholder="frame_size"
          /><small>Не меняется после создания: его хранят товары.</small></label
        >
      {/if}
      <label class="field"
        >{kind === 'brands' ? 'Название бренда' : 'Название по-русски'}<input
          required
          bind:value={draft.nameRu}
          maxlength="120"
        /></label
      >
      {#if kind !== 'brands'}
        <label class="field"
          >Название по-румынски<input
            required
            bind:value={draft.nameRo}
            maxlength="120"
          /></label
        >
      {/if}
      {#if kind === 'attributes'}
        <label class="field"
          >Единица измерения<input
            bind:value={draft.unit}
            maxlength="20"
            placeholder="мм, шт, л"
          /></label
        >
      {/if}
    </div>
    <div class="save-row">
      {#if kind !== 'attributes'}
        <label class="field slug-field"
          >Адрес на сайте<span class="slug"
            ><span>{info[kind].prefix}</span><input
              required
              bind:value={draft.slug}
              maxlength="120"
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
            /></span
          ></label
        >
      {/if}
      <button class="save" disabled={busy}
        ><Icon name="check" size={18} />{row ? 'Сохранить' : 'Добавить'}</button
      >
    </div>
    {#if row}
      <div class="delete-row">
        <p>
          {row.products > 0
            ? `Удалить можно, когда в ${info[kind].one} не останется товаров. Сейчас их ${row.products}.`
            : 'Товаров нет, можно удалить.'}
        </p>
        {#if row.products === 0}
          <button
            class="delete"
            type="button"
            disabled={busy}
            onclick={() => remove(row)}>Удалить</button
          >
        {/if}
      </div>
    {/if}
  </form>
{/snippet}

<header class="head" class:editing={open !== ''}>
  <h1>Справочники</h1>
  <div class="tabs" role="tablist" aria-label="Справочник">
    {#each ['categories', 'brands', 'attributes'] as const as value (value)}
      <button
        type="button"
        role="tab"
        aria-selected={kind === value}
        onclick={() => pick(value)}>{info[value].tab}</button
      >
    {/each}
  </div>
  <span class="spacer"></span>
  {@render tools?.()}
</header>

{#if error}<p role="alert" class="message error">{error}</p>{/if}
{#if notice}<p role="status" class="message">{notice}</p>{/if}

<div class="columns" class:editing={open !== ''}>
  <section class="ref-panel" aria-label={info[kind].tab} aria-busy={loading}>
    <div class="panel-head">
      <div>
        <h2>{info[kind].tab}</h2>
        <span>{info[kind].note}</span>
      </div>
      {#if rows.length || open === 'new'}
        <button
          class="ghost"
          type="button"
          aria-expanded={open === 'new'}
          onclick={() => toggle(null)}
          ><Icon name={open === 'new' ? 'close' : 'plus'} size={16} />{open ===
          'new'
            ? 'Отмена'
            : info[kind].add}</button
        >
      {/if}
    </div>

    {#if open === 'new'}
      <button class="back" type="button" onclick={() => toggle(null)}
        ><Icon name="arrow" size={18} />{info[kind].add}</button
      >
      <div class="new-box">{@render editor(null)}</div>
    {/if}

    {#if rows.length}
      <ul>
        {#each rows as row (row.key)}
          {@const isOpen = open === row.key}
          <li class:open={isOpen}>
            <button
              class="row"
              type="button"
              aria-expanded={isOpen}
              onclick={() => toggle(row)}
            >
              <span class="letter" aria-hidden="true">
                <svg viewBox="0 0 30 34"
                  ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"
                  ></polygon></svg
                >
                <b>{row.nameRu.charAt(0)}</b>
              </span>
              <span class="names">
                <strong>{row.nameRu}</strong>
                <small>{sub(row)}</small>
              </span>
              <span class="slug-text">{row.slug}</span>
              <span class="chev" aria-hidden="true"
                ><Icon name="arrow" size={18} /></span
              >
            </button>
            {#if isOpen && current}
              <button class="back" type="button" onclick={() => toggle(row)}
                ><Icon name="arrow" size={18} />{row.nameRu}</button
              >
              <div class="open-box">{@render editor(current)}</div>
            {/if}
          </li>
        {/each}
      </ul>
    {:else if !loading && open !== 'new'}
      <!-- Пустой справочник: объясняем, зачем он, и даём одну кнопку. -->
      <div class="empty">
        <svg viewBox="0 0 30 34" aria-hidden="true"
          ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"></polygon></svg
        >
        <strong>{info[kind].tab} пока нет</strong>
        <span
          >{kind === 'attributes'
            ? 'Характеристики описывают варианты товара: размер рамки, материал, объём. Покупатель увидит их, когда будет выбирать вариант на странице товара.'
            : info[kind].note}</span
        >
        <button class="save" type="button" onclick={() => toggle(null)}
          ><Icon name="plus" size={18} />{info[kind].add}</button
        >
      </div>
    {/if}
  </section>

  <!-- Как это увидит покупатель. -->
  <section class="preview" aria-labelledby="preview-title">
    <h2 id="preview-title">{info[kind].preview}</h2>
    {#if kind === 'categories'}
      <div class="filter">
        <span class="filter-title">Категория</span>
        {#each rows as row (row.key)}
          <span class="filter-row" class:on={row.key === open}
            ><span class="box" aria-hidden="true"></span>{row.key === open
              ? draft.nameRu || row.nameRu
              : row.nameRu}</span
          >
        {/each}
      </div>
    {:else if kind === 'brands'}
      <article class="card">
        <div class="photo" aria-hidden="true">
          <Icon name="image" size={28} />
        </div>
        <div class="card-body">
          <span class="plaque"
            >{(open && open !== 'new' ? draft.nameRu : rows[0]?.nameRu) ||
              'Бренд'}</span
          >
          <strong>Дымарь малый</strong>
          <b>240 L</b>
        </div>
      </article>
    {:else}
      {@const sample = (open ? draft : rows[0]) ?? null}
      <div class="variant">
        <span class="variant-title">Рамка Рута 435×230</span>
        <span>{sample?.nameRu || 'Характеристика'}</span>
        <div class="chips">
          <span class="chip on">1{sample?.unit ? ` ${sample.unit}` : ''}</span>
          <span class="chip">10{sample?.unit ? ` ${sample.unit}` : ''}</span>
        </div>
      </div>
    {/if}
    <p>{info[kind].previewNote}</p>
  </section>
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
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.125rem;
    padding: 0.1875rem;
    border-radius: var(--radius-pill);
    background: #e9e3d3;
  }
  .tabs button {
    min-height: 2.375rem;
    padding: 0 1rem;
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
  .ref-panel,
  .preview {
    border-radius: var(--radius-md);
    background: var(--color-paper);
    box-shadow:
      0 1px 0 rgb(23 21 15 / 4%),
      0 0.875rem 2.5rem rgb(23 21 15 / 5%);
  }
  .ref-panel {
    flex: 999 1 32rem;
    min-width: 0;
    overflow: hidden;
  }
  .panel-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 1.25rem 1.5rem 1rem;
    border-bottom: 1px solid #efe9da;
  }
  .panel-head div {
    display: grid;
    gap: 0.125rem;
  }
  h2 {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 750;
  }
  .panel-head span {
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
  .letter {
    position: relative;
    display: grid;
    flex: none;
    place-items: center;
    width: 2.625rem;
    height: 2.875rem;
  }
  .letter svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    fill: var(--color-sand);
    transition: fill 0.25s;
  }
  .open .letter svg {
    fill: var(--color-honey);
  }
  .letter b {
    position: relative;
    font-family: var(--font-display);
    font-size: 1rem;
  }
  .names {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .names strong {
    font-weight: 700;
  }
  .names small {
    overflow: hidden;
    color: var(--color-muted);
    font-size: 0.8125rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .slug-text {
    color: var(--color-muted);
    font-size: 0.8125rem;
    letter-spacing: 0.02em;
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

  /* Правка строки. */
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
  .field small {
    color: var(--color-muted);
    font-weight: 450;
  }
  .save-row {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 0.75rem;
  }
  .slug-field {
    flex: 1 1 16rem;
  }
  .slug {
    display: flex;
    align-items: center;
    overflow: hidden;
    border: 2px solid var(--color-line);
    border-radius: 0.875rem;
    background: #faf8f1;
  }
  .slug > span {
    padding: 0 0.25rem 0 0.75rem;
    color: var(--color-muted);
    font-size: 0.875rem;
    font-weight: 500;
    white-space: nowrap;
  }
  .slug input {
    flex: 1;
    min-width: 0;
    border: 0;
    border-radius: 0;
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
  .delete-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding-top: 0.75rem;
    border-top: 1px solid #f3eee2;
  }
  .delete-row p {
    margin: 0;
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .delete {
    min-height: 2.25rem;
    padding: 0 0.875rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: #fbe9e7;
    color: #8f1c13;
    font-size: 0.875rem;
    font-weight: 700;
    cursor: pointer;
  }
  .empty {
    display: grid;
    justify-items: center;
    gap: 0.5rem;
    padding: 2.5rem 1.5rem;
    text-align: center;
  }
  .empty svg {
    width: 3rem;
    height: 3.375rem;
    fill: var(--color-honey);
  }
  .empty strong {
    font-size: 1.0625rem;
  }
  .empty span {
    max-width: 28rem;
    color: var(--color-muted);
  }

  /* Превью для покупателя. */
  .preview {
    display: grid;
    flex: 1 1 18rem;
    gap: 0.875rem;
    min-width: 0;
    max-width: 24rem;
    padding: 1.25rem;
  }
  .preview h2 {
    font-size: 1rem;
  }
  .preview p {
    margin: 0;
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .filter {
    display: grid;
    gap: 0.25rem;
    padding: 1rem;
    border-radius: 1.125rem;
    background: #faf8f1;
  }
  .filter-title {
    margin-bottom: 0.25rem;
    font-size: 0.8125rem;
    font-weight: 800;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .filter-row {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0.375rem 0.5rem;
    border-radius: 0.75rem;
    font-size: 0.9375rem;
  }
  .filter-row.on {
    background: var(--color-honey-soft);
    font-weight: 750;
  }
  .box {
    width: 1.125rem;
    height: 1.125rem;
    border: 2px solid #cfc6ae;
    border-radius: 0.3rem;
  }
  .card {
    overflow: hidden;
    border-radius: 1.25rem;
    background: var(--color-paper);
    box-shadow: 0 0.75rem 2rem rgb(23 21 15 / 12%);
  }
  .photo {
    display: grid;
    aspect-ratio: 4 / 3;
    place-items: center;
    background: var(--color-sand);
    color: var(--color-muted);
  }
  .card-body {
    display: grid;
    justify-items: start;
    gap: 0.25rem;
    padding: 0.875rem 1rem 1rem;
  }
  .plaque {
    padding: 0.125rem 0.625rem;
    border-radius: var(--radius-pill);
    background: var(--color-honey);
    font-size: 0.75rem;
    font-weight: 800;
  }
  .card-body b {
    font-family: var(--font-display);
    font-size: 1.125rem;
  }
  .variant {
    display: grid;
    gap: 0.5rem;
    padding: 1rem;
    border-radius: 1.125rem;
    background: #faf8f1;
  }
  .variant-title {
    font-weight: 750;
  }
  .variant > span:nth-child(2) {
    color: var(--color-muted);
    font-size: 0.875rem;
  }
  .chips {
    display: flex;
    gap: 0.5rem;
  }
  .chip {
    padding: 0.375rem 0.875rem;
    border-radius: var(--radius-pill);
    background: var(--color-paper);
    box-shadow: inset 0 0 0 1px #e2dbc8;
    font-weight: 650;
  }
  .chip.on {
    background: var(--color-ink);
    color: #ffffff;
    box-shadow: none;
  }

  /* Кнопка «назад» нужна только телефону: там открытая запись — отдельный экран. */
  .back {
    display: none;
  }
  @media (max-width: 47.99rem) {
    .head {
      gap: 0.75rem;
    }
    .head.editing .tabs,
    .columns.editing .panel-head,
    .columns.editing li:not(.open),
    .columns.editing li.open > .row {
      display: none;
    }
    .back {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      min-height: 3rem;
      margin-bottom: 0.5rem;
      padding: 0 0.25rem;
      border: 0;
      background: transparent;
      color: var(--color-ink);
      font: inherit;
      font-size: 1.125rem;
      font-weight: 800;
      text-align: left;
      cursor: pointer;
    }
    .back :global(svg) {
      rotate: 180deg;
    }
    .tabs {
      flex: 1 1 100%;
    }
    .tabs button {
      padding: 0 0.25rem;
      font-size: 0.8125rem;
    }
    .spacer {
      display: none;
    }
    .ref-panel {
      overflow: visible;
      border-radius: 0;
      background: transparent;
      box-shadow: none;
    }
    .panel-head {
      padding: 0 0 0.75rem;
      border: 0;
    }
    .panel-head span {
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
    .slug-text {
      display: none;
    }
    .open-box {
      padding: 0 0.625rem 0.625rem;
    }
    .new-box {
      padding: 0 0 0.75rem;
      border: 0;
    }
    .preview {
      display: none;
    }
    .save-row .save {
      flex: 1 1 100%;
    }
  }
</style>
