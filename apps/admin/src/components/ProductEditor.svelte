<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import {
    api,
    draftOf,
    emptyDraft,
    errorText,
    type Draft,
    type Product,
    type Metadata,
  } from '../lib/catalog';
  import Icon from './Icon.svelte';
  import ChipSelect from './ChipSelect.svelte';
  /*
   * Редактор товара — отдельная страница вместо выезжающей панели. Слева фото с
   * превью карточки, тексты на двух языках с превью в поиске и варианты; справа статус
   * с сохранением и место товара в каталоге.
   */
  let {
    product,
    metadata,
    onSaved,
    onCancel,
    onExpired,
    tools,
  }: {
    product: Product | null;
    metadata: Metadata;
    onSaved: () => void;
    onCancel: () => void;
    onExpired: () => void;
    tools?: Snippet;
  } = $props();
  // Родитель создаёт редактор заново для каждого товара: черновик — свой снимок.
  let draft = $state(
    untrack(() => (product ? draftOf(product) : emptyDraft())),
  );
  const initial = untrack(() => JSON.stringify(draft));
  let images = $state(untrack(() => product?.images ?? []));
  let busy = $state(false);
  let error = $state('');
  let lang = $state<'ru' | 'ro'>('ru');
  let leaving = $state(false);
  let catsOpen = $state(false);
  let catSearch = $state('');
  let attributeCode = $state('');
  const dirty = $derived(JSON.stringify(draft) !== initial);
  const store = location.origin.replace('-admin', '');
  const money = new Intl.NumberFormat('ru-MD', { maximumFractionDigits: 0 });
  const statuses = [
    {
      value: 'draft',
      label: 'Черновик',
      note: 'Видят только сотрудники',
      icon: 'M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4',
    },
    {
      value: 'active',
      label: 'На витрине',
      note: 'Виден покупателям в каталоге',
      icon: 'M4 10v10h16V10M3.5 4h17l1.5 5a3 3 0 0 1-5 1.5 3 3 0 0 1-5 0 3 3 0 0 1-5 0A3 3 0 0 1 2 9l1.5-5zM10 20v-5h4v5',
    },
    {
      value: 'archived',
      label: 'Архив',
      note: 'Скрыт, но остаётся в заказах',
      icon: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4',
    },
  ] as const;
  const brandOptions = $derived([
    { value: '', label: 'Без бренда' },
    ...metadata.brands.map((b) => ({ value: b.id, label: b.name })),
  ]);
  const chosen = $derived(
    metadata.categories.filter((c) => draft.categoryIds.includes(c.id)),
  );
  const found = $derived(
    metadata.categories.filter((c) =>
      c.name.toLowerCase().includes(catSearch.trim().toLowerCase()),
    ),
  );
  const text = $derived(draft.translations[lang]);
  const prices = $derived(draft.variants.map((v) => v.priceMinor / 100));
  const fromPrice = $derived(
    prices.length
      ? `${prices.length > 1 && Math.min(...prices) !== Math.max(...prices) ? (lang === 'ru' ? 'от ' : 'de la ') : ''}${money.format(Math.min(...prices))} L`
      : '',
  );
  const brandName = $derived(
    metadata.brands.find((b) => b.id === draft.brandId)?.name ?? '',
  );

  // Пока открыт редактор, нижнее меню телефона уступает место панели сохранения.
  $effect(() => {
    document.documentElement.toggleAttribute('data-editing', true);
    return () => document.documentElement.removeAttribute('data-editing');
  });
  function toggleCategory(id: string) {
    draft.categoryIds = draft.categoryIds.includes(id)
      ? draft.categoryIds.filter((c) => c !== id)
      : [...draft.categoryIds, id];
  }
  // Системы идут в порядке справочника; пустой список значит «к любому улью».
  function toggleHive(variant: Draft['variants'][number], code: string) {
    const chosen = new Set(variant.hiveSystems ?? []);
    if (chosen.has(code)) chosen.delete(code);
    else chosen.add(code);
    variant.hiveSystems = metadata.hiveSystems
      .map((system) => system.code)
      .filter((system) => chosen.has(system));
  }
  const slotOptions = $derived([
    { value: '', label: 'Не участвует' },
    ...metadata.apiarySlots.map((slot) => ({
      value: slot.code,
      label: slot.required ? slot.name : `${slot.name}, по желанию`,
    })),
  ]);
  const slotNote = $derived(
    metadata.apiarySlots.find((slot) => slot.code === draft.apiarySlot)?.note,
  );
  function back() {
    if (dirty) leaving = true;
    else onCancel();
  }
  async function save(event?: Event) {
    event?.preventDefault();
    if (busy) return false;
    // Поле второго языка скрыто вкладкой, поэтому браузер его не проверит.
    const missing = (['ru', 'ro'] as const).find(
      (code) => !draft.translations[code].name.trim(),
    );
    if (missing) {
      lang = missing;
      error =
        missing === 'ru'
          ? 'Заполните название на русском.'
          : 'Заполните название на румынском.';
      return false;
    }
    if (!draft.categoryIds.length) {
      error = 'Выберите хотя бы одну категорию.';
      return false;
    }
    busy = true;
    error = '';
    try {
      const result = product
        ? await api.PUT('/api/v1/admin/products/{id}', {
            params: { path: { id: product.id } },
            body: { ...draft, revision: product.revision },
            signal: AbortSignal.timeout(15000),
          })
        : await api.POST('/api/v1/admin/products', {
            body: draft,
            signal: AbortSignal.timeout(15000),
          });
      if (result.error) {
        error = errorText(result.error.error.code);
        if (result.response.status === 401) onExpired();
        return false;
      }
      onSaved();
      return true;
    } catch {
      error = errorText();
      return false;
    } finally {
      busy = false;
    }
  }
  async function upload(files: FileList | null | undefined) {
    for (const file of Array.from(files ?? [])) {
      if (images.length >= 10) break;
      if (file.size > 8 * 1024 * 1024) {
        error = errorText('IMAGE_TOO_LARGE');
        continue;
      }
      busy = true;
      error = '';
      try {
        const result = await api.POST('/api/v1/admin/media', {
          body: file as unknown as string,
          bodySerializer: () => file,
          headers: { 'Content-Type': 'application/octet-stream' },
          signal: AbortSignal.timeout(60000),
        });
        if (result.data) {
          images = [...images, result.data];
          draft.mediaIds = [...draft.mediaIds, result.data.id];
        } else {
          error = errorText(result.error?.error.code);
          if (result.response.status === 401) onExpired();
        }
      } catch {
        error = errorText();
      } finally {
        busy = false;
      }
    }
  }
  function removeImage(id: string) {
    images = images.filter((i) => i.id !== id);
    draft.mediaIds = draft.mediaIds.filter((m) => m !== id);
  }
</script>

<form class="editor" onsubmit={save} aria-label="Редактор товара">
  <header class="head">
    <button
      class="back"
      type="button"
      aria-label="Назад к товарам"
      onclick={back}><Icon name="arrow" size={20} /></button
    >
    <div class="title">
      <span>Товары</span>
      <h1>{draft.translations.ru.name || 'Новый товар'}</h1>
    </div>
    {@render tools?.()}
  </header>

  {#if error}<p role="alert" class="message error">{error}</p>{/if}

  <div class="columns">
    <div class="main">
      <!-- Фото слева, крупно справа — карточка, как её увидит покупатель -->
      <section
        class="card"
        aria-labelledby="photos-title"
        ondragover={(event) => event.preventDefault()}
        ondrop={(event) => {
          event.preventDefault();
          void upload(event.dataTransfer?.files);
        }}
      >
        <div class="card-head">
          <h2 id="photos-title">Фото <small>{images.length} из 10</small></h2>
          {#if images.length < 10}<label class="ghost">
              <Icon name="upload" size={16} />Загрузить
              <input
                class="visually-hidden"
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp"
                onchange={(event) => void upload(event.currentTarget.files)}
              />
            </label>{/if}
        </div>
        <div class="photos-row">
          <div class="photos-side">
            <div class="photos">
              {#each images as image, index (image.id)}
                <figure class:main-photo={index === 0}>
                  <img
                    src={image.url}
                    alt={index === 0 ? 'Главное фото' : 'Фото товара'}
                  />
                  {#if index === 0}<span class="badge-main">Главное</span>{/if}
                  <button
                    type="button"
                    aria-label="Убрать фото"
                    onclick={() => removeImage(image.id)}
                    ><Icon name="close" size={14} /></button
                  >
                </figure>
              {/each}
              {#if images.length < 10}
                <label class="add-tile">
                  <span class="add-hex" aria-hidden="true"
                    ><svg width="40" height="46" viewBox="0 0 30 34"
                      ><polygon
                        points="15,1 29,9 29,25 15,33 1,25 1,9"
                        fill="#f5b700"
                      ></polygon><path
                        d="M15 11v12M9 17h12"
                        fill="none"
                        stroke="#17150f"
                        stroke-width="2.2"
                        stroke-linecap="round"
                      ></path></svg
                    ></span
                  >
                  Добавить<span class="visually-hidden"> фото</span>
                  <input
                    class="visually-hidden"
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/webp"
                    onchange={(event) => void upload(event.currentTarget.files)}
                  />
                </label>
              {/if}
            </div>
            <p class="hint">
              Первое фото главное. Файлы можно бросить прямо на эту карточку:
              JPEG, PNG или WebP до 8 МБ.
            </p>
          </div>
          <div class="preview">
            <span>Так товар выглядит в каталоге</span>
            <article>
              {#if images[0]}<img src={images[0].url} alt="" />{:else}<div
                  class="no-photo"
                >
                  <Icon name="image" size={28} />
                </div>{/if}
              <div class="preview-body">
                {#if brandName}<small>{brandName}</small>{/if}
                <strong>{text.name || 'Название товара'}</strong>
                <b>{fromPrice}</b>
              </div>
            </article>
          </div>
        </div>
      </section>

      <section class="card" aria-labelledby="text-title">
        <div class="card-head">
          <h2 id="text-title">Название и описание</h2>
          <div class="segmented" role="group" aria-label="Язык">
            {#each [['ru', 'Русский'], ['ro', 'Română']] as const as [code, label] (code)}
              <button
                type="button"
                aria-pressed={lang === code}
                onclick={() => (lang = code)}>{label}</button
              >
            {/each}
          </div>
        </div>
        <label class="field"
          >Название ({lang})<input
            required
            maxlength="200"
            bind:value={draft.translations[lang].name}
          /></label
        >
        <label class="field"
          >Описание ({lang})<textarea
            rows="4"
            maxlength="20000"
            bind:value={draft.translations[lang].description}></textarea></label
        >
        <div class="seo">
          <div class="seo-head">
            <strong>Поиск и соцсети</strong>
            <small>Пустые поля заполнятся из названия и описания</small>
          </div>
          <div class="snippet">
            <small
              >{store.replace(/^https?:\/\//, '')} › {lang} › catalog › {draft.slug}</small
            >
            <span>{text.seoTitle || text.name || 'Название товара'} | Bee</span>
            <p>{text.seoDescription || text.description}</p>
          </div>
          <div class="seo-fields">
            <label class="field"
              >Заголовок для поиска<input
                maxlength="200"
                placeholder={text.name}
                bind:value={draft.translations[lang].seoTitle}
              /></label
            >
            <label class="field"
              >Описание для поиска<input
                maxlength="500"
                placeholder={text.description}
                bind:value={draft.translations[lang].seoDescription}
              /></label
            >
          </div>
        </div>
      </section>

      <section class="card flush" aria-labelledby="variants-title">
        <div class="card-head padded">
          <h2 id="variants-title">Варианты и цены</h2>
          <button
            class="ghost"
            type="button"
            disabled={draft.variants.length >= 50}
            onclick={() =>
              (draft.variants = [
                ...draft.variants,
                {
                  sku: '',
                  name: '',
                  priceMinor: 0,
                  active: true,
                  attributes: {},
                },
              ])}><Icon name="plus" size={16} />Добавить вариант</button
          >
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Вариант</th>
                <th>Артикул</th>
                <th>Цена, L</th>
                <th>В продаже</th>
                <th><span class="visually-hidden">Удалить</span></th>
              </tr>
            </thead>
            <tbody>
              {#each draft.variants as variant, index}
                <tr>
                  <td
                    ><input
                      class="cell"
                      aria-label="Название варианта"
                      required
                      maxlength="160"
                      bind:value={variant.name}
                    /></td
                  >
                  <td
                    ><input
                      class="cell sku"
                      aria-label="Артикул"
                      required
                      maxlength="64"
                      bind:value={variant.sku}
                    /></td
                  >
                  <td
                    ><input
                      class="cell price"
                      aria-label="Цена, MDL"
                      required
                      type="number"
                      min="0"
                      max="1000000"
                      step="0.01"
                      value={variant.priceMinor / 100}
                      oninput={(event) =>
                        (variant.priceMinor = Math.round(
                          Number(event.currentTarget.value) * 100,
                        ))}
                    /></td
                  >
                  <td>
                    <button
                      class="switch"
                      type="button"
                      role="switch"
                      aria-checked={variant.active}
                      aria-label="Вариант в продаже"
                      onclick={() => (variant.active = !variant.active)}
                      ><span></span></button
                    >
                  </td>
                  <td class="end">
                    {#if draft.variants.length > 1}<button
                        class="remove"
                        type="button"
                        aria-label="Удалить вариант"
                        onclick={() =>
                          (draft.variants = draft.variants.filter(
                            (_, i) => i !== index,
                          ))}><Icon name="close" size={16} /></button
                      >{/if}
                  </td>
                </tr>
                {#if Object.keys(variant.attributes).length || metadata.attributes.length || metadata.hiveSystems.length || draft.apiarySlot}
                  <tr class="attrs">
                    <td colspan="5">
                      {#if metadata.hiveSystems.length}
                        <div
                          class="hives"
                          role="group"
                          aria-label={`Подходит к ульям: ${variant.name || 'вариант'}`}
                        >
                          <span class="hives-label">Ульи</span>
                          {#each metadata.hiveSystems as system}
                            <button
                              type="button"
                              aria-pressed={variant.hiveSystems?.includes(
                                system.code,
                              ) ?? false}
                              title={`Рамка ${system.frameWidthMm}×${system.frameHeightMm}`}
                              onclick={() => toggleHive(variant, system.code)}
                              >{system.name}</button
                            >
                          {/each}
                          {#if !variant.hiveSystems?.length}
                            <span class="hives-note"
                              >подходит к любому улью</span
                            >
                          {/if}
                        </div>
                      {/if}
                      {#if draft.apiarySlot}
                        <!-- Конфигуратор пасеки считает штуки: коробка из десяти рамок закрывает десять мест. -->
                        <label class="attr pack"
                          >Штук в упаковке<input
                            type="number"
                            min="1"
                            max="1000"
                            step="1"
                            required
                            value={variant.packSize ?? 1}
                            oninput={(event) =>
                              (variant.packSize = Math.min(
                                1000,
                                Math.max(
                                  1,
                                  Math.round(
                                    Number(event.currentTarget.value) || 1,
                                  ),
                                ),
                              ))}
                          /></label
                        >
                      {/if}
                      {#each Object.keys(variant.attributes) as code}
                        <label class="attr"
                          >{metadata.attributes.find((a) => a.code === code)
                            ?.name ?? code}<input
                            required
                            maxlength="300"
                            bind:value={variant.attributes[code]}
                          /><button
                            type="button"
                            aria-label="Убрать характеристику"
                            onclick={() => {
                              const { [code]: _, ...rest } = variant.attributes;
                              variant.attributes = rest;
                            }}><Icon name="close" size={12} /></button
                          ></label
                        >
                      {/each}
                      {#if metadata.attributes.length}
                        <ChipSelect
                          label="Добавить характеристику"
                          value={attributeCode}
                          options={[
                            { value: '', label: '+ Характеристика' },
                            ...metadata.attributes.map((a) => ({
                              value: a.code,
                              label: a.name,
                            })),
                          ]}
                          onChange={(code) => {
                            if (code)
                              variant.attributes = {
                                ...variant.attributes,
                                [code]: variant.attributes[code] ?? '',
                              };
                            attributeCode = '';
                          }}
                        />
                      {/if}
                    </td>
                  </tr>
                {/if}
              {/each}
            </tbody>
          </table>
        </div>
        <p class="hint padded">
          Остатки меняются в разделе «Склады и остатки».
        </p>
      </section>
    </div>

    <div class="side">
      <section class="card" aria-labelledby="status-title">
        <h2 id="status-title">Статус</h2>
        <div class="statuses" role="radiogroup" aria-label="Статус товара">
          {#each statuses as status (status.value)}
            <button
              type="button"
              role="radio"
              aria-checked={draft.status === status.value}
              onclick={() => (draft.status = status.value)}
            >
              <span class="status-hex" aria-hidden="true">
                <svg viewBox="0 0 30 34" class="hexagon"
                  ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"
                  ></polygon></svg
                >
                <svg
                  viewBox="0 0 24 24"
                  class="glyph"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.9"
                  stroke-linecap="round"
                  stroke-linejoin="round"><path d={status.icon}></path></svg
                >
              </span>
              <span class="status-text">
                <strong>{status.label}</strong>
                <small>{status.note}</small>
              </span>
              <span class="radio" aria-hidden="true"
                ><Icon name="check" size={12} /></span
              >
            </button>
          {/each}
        </div>
        <div class="actions">
          <button class="save" type="submit" disabled={busy}
            ><Icon name="check" size={18} />{busy
              ? 'Сохраняем…'
              : 'Сохранить'}</button
          >
          {#if product && product.status === 'active'}<a
              class="ghost wide"
              href="{store}/ru/catalog/{product.slug}/"
              target="_blank"
              rel="noopener"
              ><Icon name="store" size={16} /><span class="link-text"
                >Открыть на сайте</span
              ></a
            >{/if}
        </div>
      </section>

      <section class="card" aria-labelledby="place-title">
        <h2 id="place-title">Каталог</h2>
        <div class="group">
          <span class="group-label" id="cats-label">Категории</span>
          <div class="picker" class:open={catsOpen}>
            <div class="tokens">
              {#each chosen as category (category.id)}
                <span class="token"
                  >{category.name}<button
                    type="button"
                    aria-label="Убрать категорию {category.name}"
                    onclick={() => toggleCategory(category.id)}
                    ><Icon name="close" size={12} /></button
                  ></span
                >
              {/each}
              <button
                class="add-token"
                type="button"
                aria-label="Добавить категорию"
                aria-expanded={catsOpen}
                onclick={() => (catsOpen = !catsOpen)}
                ><Icon name="plus" size={14} />Добавить</button
              >
            </div>
            {#if catsOpen}
              <div class="cat-list">
                <label class="cat-search"
                  ><Icon name="search" size={16} /><span class="visually-hidden"
                    >Найти категорию</span
                  ><input
                    placeholder="Найти категорию"
                    bind:value={catSearch}
                  /></label
                >
                <div role="group" aria-labelledby="cats-label">
                  {#each found as category (category.id)}
                    {@const on = draft.categoryIds.includes(category.id)}
                    <button
                      class="cat"
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      onclick={() => toggleCategory(category.id)}
                    >
                      <svg
                        class="hex-box"
                        viewBox="0 0 30 34"
                        aria-hidden="true"
                        ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9"
                        ></polygon><path d="M9.5 17.5l3.8 3.8 7.2-7.6"
                        ></path></svg
                      >
                      {category.name}
                    </button>
                  {/each}
                  {#if !metadata.categories.length}<p class="hint">
                      Сначала создайте категорию в справочниках.
                    </p>{/if}
                </div>
              </div>
            {/if}
          </div>
        </div>
        <div class="group">
          <span class="group-label">Бренд</span>
          <ChipSelect
            label="Бренд"
            value={draft.brandId ?? ''}
            options={brandOptions}
            onChange={(value) => (draft.brandId = value || null)}
          />
        </div>
        {#if metadata.apiarySlots.length}
          <div class="group">
            <span class="group-label">Подбор пасеки</span>
            <ChipSelect
              label="Место в подборе пасеки"
              value={draft.apiarySlot ?? ''}
              options={slotOptions}
              onChange={(value) => (draft.apiarySlot = value || null)}
            />
            <small class="hint"
              >{slotNote
                ? `${slotNote} Конфигуратор берёт самый дешёвый подходящий товар в наличии.`
                : 'Товар не предлагается в конфигураторе пасеки.'}</small
            >
          </div>
        {/if}
        <label class="field"
          >Адрес на сайте<span class="slug"
            ><span>/catalog/</span><input
              required
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              maxlength="160"
              placeholder="uley-dadan-10"
              bind:value={draft.slug}
            /></span
          ><small
            >Латиница, цифры и дефис. После смены старые ссылки перестанут
            работать.</small
          ></label
        >
      </section>
    </div>
  </div>
</form>

{#if leaving}
  <div class="leave-backdrop">
    <div
      class="leave"
      role="dialog"
      aria-modal="true"
      aria-labelledby="leave-title"
    >
      <svg width="40" height="46" viewBox="0 0 30 34" aria-hidden="true"
        ><polygon points="15,1 29,9 29,25 15,33 1,25 1,9" fill="#f5b700"
        ></polygon><path
          d="M15 9.5v9"
          fill="none"
          stroke="#17150f"
          stroke-width="2.6"
          stroke-linecap="round"
        ></path><circle cx="15" cy="23.5" r="1.7" fill="#17150f"></circle></svg
      >
      <h2 id="leave-title">Сохранить изменения?</h2>
      <p>Если уйти без сохранения, изменения в товаре пропадут.</p>
      <button
        class="save"
        type="button"
        disabled={busy}
        onclick={async () => {
          leaving = false;
          await save();
        }}><Icon name="check" size={18} />Сохранить и выйти</button
      >
      <div class="leave-row">
        <button class="ghost" type="button" onclick={() => (leaving = false)}
          >Остаться</button
        >
        <button class="discard" type="button" onclick={onCancel}
          >Не сохранять</button
        >
      </div>
    </div>
  </div>
{/if}

<style>
  .head {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    margin-bottom: 1.1rem;
  }
  .back {
    display: grid;
    flex: none;
    place-items: center;
    width: 2.875rem;
    height: 2.875rem;
    padding: 0;
    border: 1px solid #e2dbc8;
    border-radius: 50%;
    background: var(--color-paper);
    color: var(--color-ink);
    rotate: 180deg;
    cursor: pointer;
  }
  .back:hover {
    border-color: var(--color-ink);
  }
  .title {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .title span {
    color: var(--color-muted);
    font-size: 0.8125rem;
    font-weight: 650;
  }
  h1 {
    margin: 0;
    overflow: hidden;
    font-family: var(--font-display);
    font-size: clamp(1.4rem, 2.6vw, 1.75rem);
    font-weight: 800;
    letter-spacing: -0.04em;
    line-height: 1.1;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .columns {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 1.1rem;
  }
  .main {
    display: grid;
    flex: 999 1 35rem;
    gap: 1.1rem;
    min-width: 0;
  }
  .side {
    display: grid;
    flex: 1 1 18rem;
    gap: 1.1rem;
    min-width: 0;
    max-width: 24rem;
  }
  .card {
    display: grid;
    gap: 0.875rem;
    padding: 1.25rem 1.5rem 1.5rem;
    border-radius: var(--radius-md);
    background: var(--color-paper);
    box-shadow:
      0 1px 0 rgb(23 21 15 / 4%),
      0 0.875rem 2.5rem rgb(23 21 15 / 5%);
  }
  .card.flush {
    padding: 1.25rem 0 0.5rem;
  }
  .padded {
    padding: 0 1.5rem;
  }
  .card-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 0.75rem;
  }
  h2 {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 750;
  }
  h2 small {
    margin-left: 0.4rem;
    color: var(--color-muted);
    font-size: 0.875rem;
    font-weight: 500;
  }
  .hint {
    margin: 0;
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .ghost {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    min-height: 2.5rem;
    padding: 0 1rem;
    border: 1px solid #e2dbc8;
    border-radius: var(--radius-pill);
    background: var(--color-paper);
    color: var(--color-ink);
    font-size: 0.875rem;
    font-weight: 700;
    text-decoration: none;
    cursor: pointer;
  }
  .ghost:hover {
    border-color: var(--color-ink);
  }
  .ghost.wide {
    width: 100%;
    min-height: 2.875rem;
  }

  /* Фото и превью карточки. */
  .photos-row {
    display: flex;
    flex-wrap: wrap;
    gap: 1.25rem;
  }
  .photos-side {
    display: grid;
    flex: 1 1 20rem;
    align-content: start;
    gap: 0.75rem;
    min-width: 0;
  }
  .photos {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.75rem;
  }
  figure {
    position: relative;
    aspect-ratio: 1;
    margin: 0;
    overflow: hidden;
    border-radius: 1.1rem;
    background: var(--color-sand);
  }
  figure img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .main-photo {
    box-shadow: 0 0 0 2px var(--color-ink);
  }
  .badge-main {
    position: absolute;
    bottom: 0.5rem;
    left: 0.5rem;
    padding: 0.2rem 0.55rem;
    border-radius: var(--radius-pill);
    background: var(--color-ink);
    color: var(--color-honey);
    font-size: 0.6875rem;
    font-weight: 800;
  }
  figure button {
    position: absolute;
    top: 0.5rem;
    right: 0.5rem;
    display: grid;
    place-items: center;
    width: 1.875rem;
    height: 1.875rem;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: rgb(255 255 255 / 90%);
    color: var(--color-ink);
    box-shadow: 0 2px 6px rgb(23 21 15 / 20%);
    cursor: pointer;
  }
  .add-tile {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    aspect-ratio: 1;
    border-radius: 1.1rem;
    background: var(--color-sand);
    font-size: 0.8125rem;
    font-weight: 700;
    cursor: pointer;
    transition:
      background-color 0.25s,
      transform 0.25s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  .add-tile:hover {
    background: var(--color-honey-soft);
    transform: translateY(-2px);
  }
  .add-hex {
    display: flex;
    transition: transform 0.5s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  .add-tile:hover .add-hex {
    transform: rotate(60deg);
  }
  .preview {
    display: grid;
    flex: 0 1 18rem;
    align-content: start;
    gap: 0.75rem;
    min-width: 15rem;
    padding: 1rem;
    border-radius: 1.4rem;
    background: var(--color-night);
  }
  .preview > span {
    color: var(--color-night-muted);
    font-size: 0.8125rem;
    font-weight: 700;
  }
  .preview article {
    overflow: hidden;
    border-radius: 1.25rem;
    background: var(--color-paper);
    box-shadow: 0 1rem 2.25rem rgb(0 0 0 / 35%);
  }
  .preview img,
  .no-photo {
    display: grid;
    width: 100%;
    aspect-ratio: 1;
    place-items: center;
    object-fit: cover;
    background: var(--color-sand);
    color: var(--color-muted);
  }
  .preview-body {
    display: grid;
    gap: 0.25rem;
    padding: 0.875rem 1rem 1rem;
  }
  .preview-body small {
    color: var(--color-muted);
    font-size: 0.75rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .preview-body b {
    font-family: var(--font-display);
    font-size: 1.125rem;
    font-weight: 800;
    letter-spacing: -0.03em;
  }

  /* Тексты: язык переключается, превью в поиске. */
  .segmented {
    display: inline-flex;
    gap: 0.25rem;
    padding: 0.25rem;
    border-radius: var(--radius-pill);
    background: var(--color-sand);
  }
  .segmented button {
    min-height: 2.25rem;
    padding: 0 0.9rem;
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
  .segmented button[aria-pressed='true'] {
    background: var(--color-ink);
    color: #ffffff;
  }
  .field {
    display: grid;
    gap: 0.375rem;
    margin: 0;
    font-size: 0.875rem;
    font-weight: 650;
  }
  .field :is(input, textarea) {
    width: 100%;
    font-size: 0.9375rem;
  }
  .field small {
    color: var(--color-muted);
    font-size: 0.75rem;
    font-weight: 450;
  }
  .seo {
    display: grid;
    gap: 0.75rem;
    padding: 1rem 1.1rem;
    border-radius: 1.1rem;
    background: #faf8f1;
  }
  .seo-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.25rem 0.75rem;
  }
  .seo-head small {
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .snippet {
    display: grid;
    gap: 0.2rem;
    padding: 0.875rem 1rem;
    border-radius: 0.875rem;
    background: var(--color-paper);
    box-shadow: inset 0 0 0 1px var(--color-line);
  }
  .snippet small,
  .snippet p {
    margin: 0;
    color: #4d5156;
    font-size: 0.8125rem;
  }
  .snippet span {
    color: #1a4fb5;
    font-size: 1.125rem;
    line-height: 1.3;
  }
  .seo-fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
    gap: 0.75rem;
  }

  /* Варианты: поля прямо в строке. */
  .table-wrap {
    overflow-x: auto;
  }
  table {
    width: 100%;
    min-width: 36rem;
    border-collapse: collapse;
  }
  th {
    padding: 0.6rem 0.5rem;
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
    padding-left: 1.1rem;
  }
  td {
    padding: 0.5rem;
    border-bottom: 1px solid #f3eee2;
  }
  .cell {
    width: 100%;
    min-height: 2.5rem;
    padding: 0 0.6rem;
    border: 0;
    border-radius: 0.6rem;
    background: transparent;
    font-weight: 650;
  }
  .cell:hover {
    background: var(--color-sand);
  }
  .cell.sku {
    font-size: 0.875rem;
    font-weight: 500;
    letter-spacing: 0.03em;
  }
  .cell.price {
    width: 7rem;
    font-family: var(--font-display);
    font-weight: 700;
  }
  .switch {
    position: relative;
    width: 2.875rem;
    height: 1.75rem;
    padding: 0;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--color-line);
    cursor: pointer;
    transition: background-color 0.25s;
  }
  .switch span {
    position: absolute;
    top: 0.1875rem;
    left: 0.1875rem;
    width: 1.375rem;
    height: 1.375rem;
    border-radius: 50%;
    background: var(--color-paper);
    transition:
      translate 0.3s cubic-bezier(0.34, 1.56, 0.64, 1),
      background-color 0.25s;
  }
  .switch[aria-checked='true'] {
    background: var(--color-ink);
  }
  .switch[aria-checked='true'] span {
    background: var(--color-honey);
    translate: 1.125rem 0;
  }
  .end {
    padding-right: 1.1rem;
    text-align: right;
  }
  .remove {
    display: inline-grid;
    place-items: center;
    width: 2.25rem;
    height: 2.25rem;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--color-muted);
    cursor: pointer;
  }
  .remove:hover {
    background: #fbe9e7;
    color: var(--color-danger);
  }
  .attrs td {
    padding-top: 0;
  }
  .attrs td,
  .attrs {
    border: 0;
  }
  /* Ульи варианта: несколько можно выбрать сразу, ничего не выбрано — к любому. */
  .hives {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem;
    margin: 0 0 0.5rem;
  }
  .hives-label {
    margin-right: 0.25rem;
    color: var(--color-muted);
    font-size: 0.75rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .hives button {
    min-height: 1.875rem;
    padding: 0 0.75rem;
    border: 1px solid #dcd5c3;
    border-radius: var(--radius-pill);
    background: var(--color-paper);
    font-size: 0.8125rem;
    font-weight: 650;
    cursor: pointer;
  }
  .hives button[aria-pressed='true'] {
    border-color: var(--color-ink);
    background: var(--color-ink);
    color: #ffffff;
  }
  .hives-note {
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .attr {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    margin: 0 0.5rem 0.5rem 0;
    padding: 0.25rem 0.4rem 0.25rem 0.75rem;
    border-radius: var(--radius-pill);
    background: var(--color-sand);
    font-size: 0.8125rem;
    font-weight: 650;
  }
  .attr.pack input {
    width: 5rem;
  }
  .attr input {
    width: 8rem;
    min-height: 1.875rem;
    padding: 0 0.5rem;
    border-radius: var(--radius-pill);
    font-size: 0.8125rem;
  }
  .attr button {
    display: grid;
    place-items: center;
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    cursor: pointer;
  }

  /* Статус: три карточки, под ними сохранение. */
  .statuses {
    display: grid;
    gap: 0.5rem;
  }
  .statuses button {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    padding: 0.75rem 0.875rem;
    border: 0;
    border-radius: 1rem;
    background: #faf8f1;
    box-shadow: inset 0 0 0 1px var(--color-line);
    color: var(--color-ink);
    text-align: left;
    cursor: pointer;
    transition:
      background-color 0.25s,
      box-shadow 0.25s,
      transform 0.2s;
  }
  .statuses button:hover {
    transform: translateY(-1px);
  }
  .statuses button[aria-checked='true'] {
    background: var(--color-paper);
    box-shadow:
      0 0 0 2px var(--color-ink),
      0 0.5rem 1.25rem rgb(23 21 15 / 8%);
  }
  .status-hex {
    position: relative;
    display: grid;
    flex: none;
    place-items: center;
    width: 2.125rem;
    height: 2.375rem;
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
    width: 1.05rem;
    height: 1.05rem;
  }
  [aria-checked='true'] .hexagon {
    fill: var(--color-honey);
  }
  [aria-checked='true'] .status-hex {
    color: var(--color-ink);
  }
  .status-text {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .status-text strong {
    font-weight: 750;
  }
  .status-text small {
    color: var(--color-muted);
    font-size: 0.8125rem;
  }
  .radio {
    display: grid;
    flex: none;
    place-items: center;
    width: 1.375rem;
    height: 1.375rem;
    border: 2px solid #cfc6ae;
    border-radius: 50%;
    color: transparent;
  }
  [aria-checked='true'] .radio {
    border-color: var(--color-ink);
    background: var(--color-ink);
    color: var(--color-honey);
  }
  .actions {
    display: grid;
    gap: 0.5rem;
    padding-top: 0.875rem;
    border-top: 1px solid var(--color-line);
  }
  .save {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    width: 100%;
    min-height: 3.125rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: var(--color-ink);
    color: #ffffff;
    font-size: 1rem;
    font-weight: 750;
    box-shadow: 0 0.5rem 1.1rem rgb(23 21 15 / 18%);
    cursor: pointer;
  }
  .save :global(svg) {
    color: var(--color-honey);
  }
  .save:disabled {
    opacity: 0.6;
  }

  /* Каталог: категории плашками и список с поиском. */
  .group {
    display: grid;
    gap: 0.4rem;
  }
  .group-label {
    font-size: 0.875rem;
    font-weight: 650;
  }
  .picker {
    overflow: hidden;
    border: 2px solid var(--color-line);
    border-radius: 1rem;
    transition:
      border-color 0.28s,
      box-shadow 0.28s;
  }
  .picker.open {
    border-color: var(--color-ink);
    box-shadow: 0 0 0 4px rgb(245 183 0 / 24%);
  }
  .tokens {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.375rem;
    padding: 0.5rem;
  }
  .token {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 2rem;
    padding: 0 0.25rem 0 0.75rem;
    border-radius: var(--radius-pill);
    background: var(--color-ink);
    color: #ffffff;
    font-size: 0.8125rem;
    font-weight: 650;
  }
  .token button {
    display: grid;
    place-items: center;
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--color-honey);
    cursor: pointer;
  }
  .add-token {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    min-height: 2rem;
    padding: 0 0.6rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--color-muted);
    font-size: 0.8125rem;
    font-weight: 650;
    cursor: pointer;
  }
  .cat-list {
    border-top: 1px solid var(--color-line);
  }
  .cat-search {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.6rem 0.875rem;
    border-bottom: 1px solid #f3eee2;
    color: var(--color-muted);
  }
  .cat-search input {
    flex: 1;
    min-width: 0;
    min-height: 0;
    padding: 0;
    border: 0;
    background: transparent;
    box-shadow: none;
    font-size: 0.875rem;
    outline: none;
  }
  .cat {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    width: 100%;
    min-height: 2.5rem;
    padding: 0 0.875rem;
    border: 0;
    background: transparent;
    color: var(--color-ink);
    font-size: 0.875rem;
    text-align: left;
    cursor: pointer;
  }
  .cat:hover {
    background: #faf8f1;
  }
  .hex-box {
    width: 1.25rem;
    height: 1.375rem;
  }
  .hex-box polygon {
    fill: #ffffff;
    stroke: #cfc6ae;
    stroke-width: 2.4;
    transition:
      fill 0.25s,
      stroke 0.25s;
  }
  .hex-box path {
    fill: none;
    stroke: transparent;
    stroke-width: 3;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .cat[aria-checked='true'] {
    font-weight: 700;
  }
  .cat[aria-checked='true'] polygon {
    fill: var(--color-honey);
    stroke: var(--color-honey);
  }
  .cat[aria-checked='true'] path {
    stroke: var(--color-ink);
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
  }
  .slug input {
    flex: 1;
    min-width: 0;
    border: 0;
    border-radius: 0;
  }

  /* Вопрос при выходе без сохранения. */
  .leave-backdrop {
    position: fixed;
    inset: 0;
    z-index: 70;
    display: grid;
    place-items: center;
    padding: 1rem;
    background: rgb(23 21 15 / 55%);
    backdrop-filter: blur(4px);
    animation: fade 0.3s both;
  }
  .leave {
    display: grid;
    gap: 0.875rem;
    width: min(27.5rem, 100%);
    padding: 1.75rem;
    border-radius: 1.75rem;
    background: var(--color-paper);
    box-shadow: 0 1.875rem 5rem rgb(23 21 15 / 35%);
    animation: pop 0.45s cubic-bezier(0.34, 1.56, 0.64, 1) both;
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
  @keyframes pop {
    from {
      opacity: 0;
      scale: 0.9;
      translate: 0 0.75rem;
    }
  }
  .leave h2 {
    font-family: var(--font-display);
    font-size: 1.375rem;
    font-weight: 800;
    letter-spacing: -0.03em;
  }
  .leave p {
    margin: 0;
    color: var(--color-muted);
  }
  .leave-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.5rem;
  }
  .discard {
    min-height: 2.875rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: #fbe9e7;
    color: #8f1c13;
    font-weight: 650;
    cursor: pointer;
  }

  @media (prefers-reduced-motion: reduce) {
    .leave-backdrop,
    .leave {
      animation: none;
    }
  }

  /* Телефон: одна колонка, сохранение — в стеклянном «облаке» внизу. */
  @media (max-width: 47.99rem) {
    .side {
      max-width: none;
    }
    /* Длинное название переносится на вторую строку, а не обрезается многоточием. */
    h1 {
      display: -webkit-box;
      font-size: 1.3rem;
      white-space: normal;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
    }
    /* Превью карточки на телефоне строкой: фото слева, название и цена справа,
       чтобы оно не занимало весь экран над формой. */
    .preview {
      flex-basis: 100%;
      min-width: 0;
    }
    .preview article {
      display: grid;
      grid-template-columns: 5.5rem minmax(0, 1fr);
      min-height: 5.5rem;
    }
    .preview img,
    .no-photo {
      height: 100%;
      aspect-ratio: auto;
    }
    .preview-body {
      align-content: center;
    }
    .card {
      padding: 1rem;
    }
    .card.flush {
      padding: 1rem 0 0.25rem;
    }
    .padded {
      padding: 0 1rem;
    }
    .actions {
      position: fixed;
      z-index: 45;
      right: 0.75rem;
      bottom: 1rem;
      left: 0.75rem;
      padding: 0.5rem;
      border: 1px solid rgb(255 255 255 / 75%);
      border-radius: 1.875rem;
      background: rgb(255 255 255 / 42%);
      backdrop-filter: blur(22px) saturate(180%);
      -webkit-backdrop-filter: blur(22px) saturate(180%);
      box-shadow: 0 1.125rem 2.5rem rgb(23 21 15 / 22%);
    }
    .actions {
      display: flex;
      flex-direction: row-reverse;
    }
    .actions .wide {
      flex: none;
      width: 3.125rem;
      min-height: 3.125rem;
      padding: 0;
      border: 0;
      background: rgb(255 255 255 / 85%);
    }
    .link-text {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    /* Варианты — карточками: название сверху, артикул, цена и переключатель под ним. */
    .table-wrap {
      overflow: visible;
    }
    table,
    tbody,
    td {
      display: block;
      min-width: 0;
    }
    thead {
      display: none;
    }
    tr:not(.attrs) {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto auto;
      align-items: center;
      gap: 0.25rem 0.5rem;
      padding: 0.75rem 1rem 0.5rem;
      border-top: 1px solid #f3eee2;
    }
    tr.attrs {
      display: block;
      padding: 0 1rem 0.5rem;
    }
    td,
    td:first-child,
    .end {
      padding: 0;
      border: 0;
    }
    tr:not(.attrs) td:first-child {
      grid-column: 1 / 3;
    }
    .end {
      grid-column: 3;
      grid-row: 1;
    }
    .cell.price {
      width: 6.5rem;
      text-align: right;
    }
  }
</style>
