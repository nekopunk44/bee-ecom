-- Loyalty, stage four: sales. A sale takes a percent off a category, a brand or chosen
-- products for a period; on the storefront the old price may stay crossed out. How a sale
-- sits with the level discount, a promo code and points is one setting for the whole shop:
-- the level either gives way to the larger of the two discounts or adds on top, a code
-- either skips sale goods or covers them, points are earned on sale goods or not.
-- The price a customer pays for a variant now comes from variant_unit_price everywhere:
-- the cart, checkout, the order lines and the order total.

CREATE TABLE loyalty_sales (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name_ru text NOT NULL CHECK (length(btrim(name_ru)) BETWEEN 1 AND 80),
    name_ro text NOT NULL CHECK (length(btrim(name_ro)) BETWEEN 1 AND 80),
    discount_percent integer NOT NULL CHECK (discount_percent BETWEEN 1 AND 90),
    scope text NOT NULL CHECK (scope IN ('category', 'brand', 'products')),
    starts_on date NOT NULL DEFAULT current_date,
    ends_on date,
    show_old_price boolean NOT NULL DEFAULT true,
    stopped_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (ends_on IS NULL OR ends_on >= starts_on)
);

-- What a sale covers: exactly one of a category, a brand or a product per row.
CREATE TABLE loyalty_sale_targets (
    sale_id uuid NOT NULL REFERENCES loyalty_sales(id) ON DELETE CASCADE,
    category_id uuid REFERENCES categories(id) ON DELETE CASCADE,
    brand_id uuid REFERENCES brands(id) ON DELETE CASCADE,
    product_id uuid REFERENCES products(id) ON DELETE CASCADE,
    CHECK (num_nonnulls(category_id, brand_id, product_id) = 1),
    UNIQUE NULLS NOT DISTINCT (sale_id, category_id, brand_id, product_id)
);
CREATE INDEX loyalty_sale_targets_category ON loyalty_sale_targets(category_id) WHERE category_id IS NOT NULL;
CREATE INDEX loyalty_sale_targets_brand ON loyalty_sale_targets(brand_id) WHERE brand_id IS NOT NULL;
CREATE INDEX loyalty_sale_targets_product ON loyalty_sale_targets(product_id) WHERE product_id IS NOT NULL;

ALTER TABLE shop_settings
    -- 'max': on sale goods the larger of the sale and the level discount; 'both': one after the other.
    ADD COLUMN sale_with_level text NOT NULL DEFAULT 'max' CHECK (sale_with_level IN ('max', 'both')),
    ADD COLUMN promo_on_sale boolean NOT NULL DEFAULT false,
    ADD COLUMN bonus_on_sale boolean NOT NULL DEFAULT true;

-- An order line remembers the price before the sale and the sale itself.
ALTER TABLE order_items
    ADD COLUMN full_price_minor bigint CHECK (full_price_minor >= 0),
    ADD COLUMN sale_id uuid REFERENCES loyalty_sales(id) ON DELETE SET NULL;

CREATE FUNCTION sale_status(s loyalty_sales) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN s.stopped_at IS NOT NULL OR (s.ends_on IS NOT NULL AND s.ends_on < current_date) THEN 'done'
        WHEN s.starts_on > current_date THEN 'soon'
        ELSE 'live'
    END
$$;

-- The running sale with the largest discount that covers the variant's product, if any.
CREATE FUNCTION variant_sale(variant uuid) RETURNS loyalty_sales LANGUAGE sql STABLE AS $$
    SELECT s.*
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    JOIN loyalty_sales s ON sale_status(s) = 'live'
    WHERE v.id = variant AND EXISTS (
        SELECT 1 FROM loyalty_sale_targets t
        WHERE t.sale_id = s.id AND (
            t.product_id = p.id
            OR t.brand_id = p.brand_id
            OR t.category_id IN (SELECT category_id FROM product_categories WHERE product_id = p.id)))
    ORDER BY s.discount_percent DESC, s.ends_on NULLS LAST, s.id
    LIMIT 1
$$;

-- What the customer pays for one unit: the variant price less the running sale.
CREATE FUNCTION variant_unit_price(variant uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT v.price_minor - COALESCE(v.price_minor * (variant_sale(v.id)).discount_percent / 100, 0)
    FROM product_variants v
    WHERE v.id = variant
$$;

-- The sale as the storefront shows it, or JSON null.
CREATE FUNCTION variant_sale_document(variant uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN s.id IS NULL THEN 'null'::jsonb ELSE jsonb_build_object(
        'id',             s.id,
        'name',           jsonb_build_object('ru', s.name_ru, 'ro', s.name_ro),
        'percent',        s.discount_percent,
        'priceMinor',     variant_unit_price(variant),
        'showOldPrice',   s.show_old_price,
        'endsOn',         s.ends_on) END
    FROM (SELECT (variant_sale(variant)).*) s
$$;

-- What the customer's cart costs after sales, split for the pricing rules.
CREATE FUNCTION cart_sale_split(customer uuid) RETURNS TABLE (
    regular_minor bigint,  -- lines without a sale
    sale_full_minor bigint, -- sale lines at the old price
    sale_paid_minor bigint, -- sale lines at the sale price
    level_gap jsonb         -- per sale line: old price total and sale percent
) LANGUAGE sql STABLE AS $$
    WITH lines AS (
        SELECT v.price_minor * ci.quantity AS full_minor,
               variant_unit_price(v.id) * ci.quantity AS paid_minor,
               (variant_sale(v.id)).discount_percent AS percent
        FROM customer_carts c
        JOIN customer_cart_items ci ON ci.cart_id = c.id
        JOIN product_variants v ON v.id = ci.variant_id
        WHERE c.user_id = customer
    )
    SELECT COALESCE(sum(full_minor) FILTER (WHERE percent IS NULL), 0)::bigint,
           COALESCE(sum(full_minor) FILTER (WHERE percent IS NOT NULL), 0)::bigint,
           COALESCE(sum(paid_minor) FILTER (WHERE percent IS NOT NULL), 0)::bigint,
           COALESCE(jsonb_agg(jsonb_build_array(full_minor, percent)) FILTER (WHERE percent IS NOT NULL), '[]'::jsonb)
    FROM lines
$$;

-- The cart total at the prices the customer pays.
CREATE FUNCTION cart_items_total(customer uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT COALESCE(sum(variant_unit_price(v.id) * ci.quantity), 0)::bigint
    FROM customer_carts c
    JOIN customer_cart_items ci ON ci.cart_id = c.id
    JOIN product_variants v ON v.id = ci.variant_id
    WHERE c.user_id = customer
$$;

-- Order lines take the sale price at the moment of the order and remember the old one.
CREATE FUNCTION order_items_apply_sale() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    s loyalty_sales;
BEGIN
    s := variant_sale(NEW.variant_id);
    IF s.id IS NOT NULL THEN
        NEW.full_price_minor := NEW.unit_price_minor;
        NEW.unit_price_minor := variant_unit_price(NEW.variant_id);
        NEW.sale_id := s.id;
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER order_items_apply_sale BEFORE INSERT ON order_items
    FOR EACH ROW EXECUTE FUNCTION order_items_apply_sale();

-- ─── Documents ──────────────────────────────────────────────────────────────

-- The cart shows the price to pay, the old price and the sale behind it.
CREATE OR REPLACE FUNCTION customer_cart_document(customer uuid, language text) RETURNS jsonb
LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'items', COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'variantId', v.id,
            'productSlug', p.slug,
            'sku', v.sku,
            'name', COALESCE(selected.name, fallback.name, p.slug),
            'variantName', v.name,
            'quantity', ci.quantity,
            'unitPriceMinor', variant_unit_price(v.id),
            'fullPriceMinor', v.price_minor,
            'sale', variant_sale_document(v.id),
            'currency', v.currency,
            'available', CASE WHEN v.active AND p.status = 'active'
                              THEN COALESCE(stock.available, 0) ELSE 0 END
        ) ORDER BY p.slug, v.sku)
        FROM customer_carts c
        JOIN customer_cart_items ci ON ci.cart_id = c.id
        JOIN product_variants v ON v.id = ci.variant_id
        JOIN products p ON p.id = v.product_id
        LEFT JOIN product_translations selected ON selected.product_id = p.id AND selected.locale = language
        LEFT JOIN product_translations fallback ON fallback.product_id = p.id AND fallback.locale = CASE language WHEN 'ru' THEN 'ro' ELSE 'ru' END
        LEFT JOIN LATERAL (
            SELECT sum(b.on_hand - b.reserved)::integer AS available
            FROM inventory_balances b JOIN warehouses w ON w.id = b.warehouse_id AND w.active
            WHERE b.variant_id = v.id
        ) stock ON true
        WHERE c.user_id = customer AND language IN ('ru', 'ro')
    ), '[]'::jsonb)
    )
$$;

-- Checkout totals at sale prices.
CREATE OR REPLACE FUNCTION checkout_document(customer uuid, language text) RETURNS jsonb LANGUAGE sql STABLE AS $$
    WITH total AS (
        SELECT cart_items_total(customer) AS minor
    ), cart AS (
        SELECT (SELECT promo_code_id FROM customer_carts WHERE user_id = customer) AS promo,
               COALESCE((SELECT use_bonus FROM customer_carts WHERE user_id = customer), false) AS use_bonus
    ), price AS (
        SELECT cart_pricing(customer, language, total.minor, cart.promo, cart.use_bonus) AS doc
        FROM total, cart
    )
    SELECT jsonb_build_object(
        'cart',              customer_cart_document(customer, language),
        'itemsTotalMinor',   total.minor,
        -- What the sales took off, already inside the line prices.
        'saleMinor',         (price.doc->>'saleMinor')::bigint,
        -- The level discount is what is really taken: a code may cancel it.
        'level',             loyalty_customer_document(customer, language, total.minor)
                             || jsonb_build_object('discountMinor', (price.doc->>'discountMinor')::bigint),
        'promo',             CASE WHEN price.doc->>'promoCode' IS NULL THEN 'null'::jsonb
                                  ELSE jsonb_build_object(
                                      'code',          price.doc->>'promoCode',
                                      'discountMinor', (price.doc->>'promoMinor')::bigint,
                                      'failure',       price.doc->'promoFailure') END,
        'bonus',             bonus_customer_document(customer,
                                 total.minor - (price.doc->>'discountMinor')::bigint
                                 - (price.doc->>'promoMinor')::bigint),
        'courierPriceMinor', (SELECT courier_price_minor FROM shop_settings),
        'warehouses', COALESCE((
            SELECT jsonb_agg(wrow ORDER BY wrow->>'name')
            FROM (
                SELECT jsonb_build_object(
                    'id',    w.id,
                    'name',  w.name,
                    'ready', NOT EXISTS (
                        SELECT 1
                        FROM customer_carts c2
                        JOIN customer_cart_items ci2 ON ci2.cart_id = c2.id
                        WHERE c2.user_id = customer
                          AND COALESCE((
                              SELECT b.on_hand - b.reserved
                              FROM inventory_balances b
                              WHERE b.warehouse_id = w.id AND b.variant_id = ci2.variant_id
                          ), 0) < ci2.quantity
                    )
                ) AS wrow
                FROM warehouses w
                WHERE w.active
            ) sub
        ), '[]'::jsonb)
    )
    FROM total, price
$$;

-- Catalog products carry the running sale of each variant; the base price stays as it is.
CREATE OR REPLACE FUNCTION catalog_document(product_key uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
   'id', p.id, 'slug', p.slug, 'status', p.status, 'revision', p.revision,
   'brandId', p.brand_id,
   'categoryIds', COALESCE((SELECT jsonb_agg(category_id ORDER BY category_id) FROM product_categories WHERE product_id=p.id), '[]'),
   'translations', COALESCE((SELECT jsonb_object_agg(locale, jsonb_build_object('name',name,'description',description,'seoTitle',seo_title,'seoDescription',seo_description)) FROM product_translations WHERE product_id=p.id), '{}'),
   'variants', COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'sku',v.sku,'name',v.name,'priceMinor',v.price_minor,'currency',v.currency,'active',v.active,
     'sale',variant_sale_document(v.id),
     'attributes',COALESCE((SELECT jsonb_object_agg(attribute_code,value) FROM product_attribute_values WHERE variant_id=v.id),'{}')) ORDER BY v.sku)
     FROM product_variants v WHERE v.product_id=p.id), '[]'),
   'images', COALESCE((SELECT jsonb_agg(jsonb_build_object('id',media_id,'url','/api/v1/media/'||media_id||'/640.webp','srcSet','/api/v1/media/'||media_id||'/320.webp 320w, /api/v1/media/'||media_id||'/640.webp 640w, /api/v1/media/'||media_id||'/1280.webp 1280w') ORDER BY position) FROM product_images WHERE product_id=p.id), '[]')
 ) FROM products p WHERE p.id=product_key
$$;

-- ─── Pricing ────────────────────────────────────────────────────────────────

-- The price, step by step: sales are already in the line prices; then the level
-- discount by the shop rule, then the code, then points.
CREATE OR REPLACE FUNCTION cart_pricing(customer uuid, language text, items_total bigint,
                                        promo uuid, use_bonus boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
    level loyalty_levels;
    p promo_codes;
    s shop_settings;
    split record;
    line jsonb;
    level_minor bigint := 0;
    level_regular bigint := 0;
    label text;
    promo_minor bigint := 0;
    failure text;
    base bigint;
    usable integer;
BEGIN
    SELECT * INTO s FROM shop_settings;
    SELECT * INTO split FROM cart_sale_split(customer);
    level := loyalty_level_of(customer);
    IF level.id IS NOT NULL AND level.discount_percent > 0 THEN
        level_regular := split.regular_minor * level.discount_percent / 100;
        level_minor := level_regular;
        IF s.sale_with_level = 'both' THEN
            level_minor := level_minor + split.sale_paid_minor * level.discount_percent / 100;
        ELSE
            -- The larger of the two: on a sale line the level adds only what the sale fell short of.
            FOR line IN SELECT value FROM jsonb_array_elements(split.level_gap) LOOP
                level_minor := level_minor + (line->>0)::bigint
                    * GREATEST(level.discount_percent - (line->>1)::integer, 0) / 100;
            END LOOP;
        END IF;
        IF level_minor > 0 THEN
            label := CASE WHEN language = 'ro' THEN level.name_ro ELSE level.name_ru END;
        END IF;
    END IF;
    IF promo IS NOT NULL THEN
        SELECT * INTO p FROM promo_codes WHERE id = promo;
        failure := CASE WHEN p.id IS NULL THEN 'NOT_FOUND'
                        ELSE promo_failure(customer, p, items_total) END;
        IF failure IS NULL THEN
            -- A code that skips sale goods works on the rest of the cart only.
            base := CASE WHEN s.promo_on_sale THEN items_total ELSE split.regular_minor END;
            IF base <= 0 THEN
                failure := 'SALE_ONLY';
            ELSE
                IF NOT p.with_level THEN
                    level_minor := 0;
                    level_regular := 0;
                    label := NULL;
                END IF;
                base := base - CASE WHEN s.promo_on_sale THEN level_minor ELSE level_regular END;
                promo_minor := CASE WHEN p.kind = 'percent' THEN base * p.value / 100
                                    ELSE LEAST(p.value, base) END;
            END IF;
        END IF;
    END IF;
    usable := bonus_usable(customer, items_total - level_minor - promo_minor);
    RETURN jsonb_build_object(
        'saleMinor',     split.sale_full_minor - split.sale_paid_minor,
        'discountMinor', level_minor,
        'discountLabel', label,
        'promoId',       CASE WHEN failure IS NULL THEN p.id END,
        'promoCode',     p.code,
        'promoMinor',    promo_minor,
        'promoFailure',  failure,
        'usable',        usable,
        'bonusMinor',    CASE WHEN use_bonus THEN usable::bigint * 100 ELSE 0 END
    );
END
$$;

-- The order total is taken from the cart at sale prices before the order is priced.
CREATE OR REPLACE FUNCTION orders_apply_pricing() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    cart customer_carts;
    price jsonb;
BEGIN
    SELECT * INTO cart FROM customer_carts WHERE user_id = NEW.customer_id;
    NEW.items_total_minor := cart_items_total(NEW.customer_id);
    price := cart_pricing(NEW.customer_id, NEW.language, NEW.items_total_minor,
                          cart.promo_code_id, COALESCE(cart.use_bonus, false));
    NEW.discount_minor := (price->>'discountMinor')::bigint;
    NEW.discount_label := price->>'discountLabel';
    NEW.promo_code_id := (price->>'promoId')::uuid;
    NEW.promo_code := CASE WHEN price->>'promoId' IS NOT NULL THEN price->>'promoCode' END;
    NEW.promo_minor := (price->>'promoMinor')::bigint;
    NEW.bonus_spent_minor := (price->>'bonusMinor')::bigint;
    RETURN NEW;
END
$$;

-- Points on sale goods only when the shop allows it.
CREATE OR REPLACE FUNCTION orders_settle_points() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    s shop_settings;
    base bigint;
    earned integer;
BEGIN
    SELECT * INTO s FROM shop_settings;
    IF NEW.status = 'completed' AND s.bonus_enabled THEN
        base := NEW.items_total_minor - NEW.discount_minor - NEW.promo_minor
                - CASE WHEN s.bonus_exclude_paid THEN NEW.bonus_spent_minor ELSE 0 END;
        IF NOT s.bonus_on_sale THEN
            base := base - COALESCE((
                SELECT sum(oi.unit_price_minor * oi.quantity)
                FROM order_items oi
                WHERE oi.order_id = NEW.id AND oi.sale_id IS NOT NULL
            ), 0);
        END IF;
        earned := (GREATEST(base, 0) * s.bonus_earn_percent / 100 / 100)::integer;
        IF earned > 0 THEN
            INSERT INTO bonus_entries(customer_id, kind, points, order_id, expires_at)
                VALUES (NEW.customer_id, 'earn', earned, NEW.id, bonus_expiry())
                ON CONFLICT DO NOTHING;
        END IF;
    ELSIF NEW.status = 'cancelled' AND NEW.bonus_spent_minor > 0 THEN
        INSERT INTO bonus_entries(customer_id, kind, points, order_id, expires_at)
            VALUES (NEW.customer_id, 'refund', (NEW.bonus_spent_minor / 100)::integer, NEW.id, bonus_expiry())
            ON CONFLICT DO NOTHING;
    END IF;
    RETURN NEW;
END
$$;

-- ─── Admin ──────────────────────────────────────────────────────────────────

CREATE FUNCTION sale_document(s loyalty_sales) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'id',              s.id,
        'nameRu',          s.name_ru,
        'nameRo',          s.name_ro,
        'discountPercent', s.discount_percent,
        'scope',           s.scope,
        'targets',         COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id',   COALESCE(t.category_id, t.brand_id, t.product_id),
                       'name', COALESCE(ct.name, b.name, pt.name))
                   ORDER BY COALESCE(ct.name, b.name, pt.name))
            FROM loyalty_sale_targets t
            LEFT JOIN category_translations ct ON ct.category_id = t.category_id AND ct.locale = 'ru'
            LEFT JOIN brands b ON b.id = t.brand_id
            LEFT JOIN product_translations pt ON pt.product_id = t.product_id AND pt.locale = 'ru'
            WHERE t.sale_id = s.id), '[]'::jsonb),
        'startsOn',        s.starts_on,
        'endsOn',          s.ends_on,
        'showOldPrice',    s.show_old_price,
        'status',          sale_status(s),
        -- How many products the sale covers and how many units went in orders.
        'products',        (SELECT count(*) FROM products p WHERE EXISTS (
                               SELECT 1 FROM loyalty_sale_targets t
                               WHERE t.sale_id = s.id AND (
                                   t.product_id = p.id OR t.brand_id = p.brand_id
                                   OR t.category_id IN (SELECT category_id FROM product_categories
                                                        WHERE product_id = p.id)))),
        'sold',            (SELECT COALESCE(sum(oi.quantity), 0)
                            FROM order_items oi JOIN orders o ON o.id = oi.order_id
                            WHERE oi.sale_id = s.id AND o.status <> 'cancelled')
    )
$$;

CREATE FUNCTION admin_sales_document() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'sales', COALESCE((
            SELECT jsonb_agg(sale_document(s)
                   ORDER BY CASE sale_status(s) WHEN 'live' THEN 0 WHEN 'soon' THEN 1 ELSE 2 END,
                            s.starts_on DESC, s.name_ru)
            FROM loyalty_sales s), '[]'::jsonb),
        'rules', (SELECT jsonb_build_object(
                      'saleWithLevel', sale_with_level,
                      'promoOnSale',   promo_on_sale,
                      'bonusOnSale',   bonus_on_sale)
                  FROM shop_settings)
    )
$$;

-- key NULL creates a sale. Saving a finished sale with new dates starts it again.
CREATE FUNCTION admin_sale_save(key uuid, body jsonb, actor uuid, correlation uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    saved loyalty_sales;
    target text;
BEGIN
    IF jsonb_typeof(body->'targets') IS DISTINCT FROM 'array'
       OR jsonb_array_length(body->'targets') = 0 THEN
        RETURN jsonb_build_object('failure', 'NO_TARGETS');
    END IF;
    IF key IS NULL THEN
        INSERT INTO loyalty_sales(name_ru, name_ro, discount_percent, scope, starts_on, ends_on, show_old_price)
        VALUES (btrim(body->>'nameRu'), btrim(body->>'nameRo'), (body->>'discountPercent')::integer,
                body->>'scope', (body->>'startsOn')::date, (body->>'endsOn')::date,
                COALESCE((body->>'showOldPrice')::boolean, true))
        RETURNING * INTO saved;
    ELSE
        UPDATE loyalty_sales SET
            name_ru = btrim(body->>'nameRu'), name_ro = btrim(body->>'nameRo'),
            discount_percent = (body->>'discountPercent')::integer, scope = body->>'scope',
            starts_on = (body->>'startsOn')::date, ends_on = (body->>'endsOn')::date,
            show_old_price = COALESCE((body->>'showOldPrice')::boolean, true),
            stopped_at = NULL
        WHERE id = key
        RETURNING * INTO saved;
        IF saved.id IS NULL THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
        DELETE FROM loyalty_sale_targets WHERE sale_id = saved.id;
    END IF;
    FOR target IN SELECT value FROM jsonb_array_elements_text(body->'targets') LOOP
        INSERT INTO loyalty_sale_targets(sale_id, category_id, brand_id, product_id)
        VALUES (saved.id,
                CASE WHEN saved.scope = 'category' THEN target::uuid END,
                CASE WHEN saved.scope = 'brand' THEN target::uuid END,
                CASE WHEN saved.scope = 'products' THEN target::uuid END)
        ON CONFLICT DO NOTHING;
    END LOOP;
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id, changes)
        VALUES (actor, CASE WHEN key IS NULL THEN 'sale.created' ELSE 'sale.updated' END,
                saved.id, correlation, body);
    RETURN sale_document(saved);
EXCEPTION
    WHEN check_violation OR invalid_datetime_format OR invalid_text_representation
         OR foreign_key_violation OR not_null_violation THEN
        RETURN jsonb_build_object('failure', 'CONFLICT');
END
$$;

CREATE FUNCTION admin_sale_stop(key uuid, actor uuid, correlation uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    saved loyalty_sales;
BEGIN
    UPDATE loyalty_sales SET stopped_at = now() WHERE id = key AND stopped_at IS NULL RETURNING * INTO saved;
    IF saved.id IS NULL THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id)
        VALUES (actor, 'sale.stopped', key, correlation);
    RETURN sale_document(saved);
END
$$;

-- A sale that some order line used stays: the line refers to it.
CREATE FUNCTION admin_sale_delete(key uuid, actor uuid, correlation uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM order_items WHERE sale_id = key) THEN
        RETURN jsonb_build_object('failure', 'IN_USE');
    END IF;
    DELETE FROM loyalty_sales WHERE id = key;
    IF NOT FOUND THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id)
        VALUES (actor, 'sale.deleted', key, correlation);
    RETURN jsonb_build_object('deleted', true);
END
$$;

CREATE FUNCTION admin_sale_rules_save(body jsonb, actor uuid, correlation uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
    UPDATE shop_settings SET
        sale_with_level = COALESCE(body->>'saleWithLevel', sale_with_level),
        promo_on_sale = COALESCE((body->>'promoOnSale')::boolean, promo_on_sale),
        bonus_on_sale = COALESCE((body->>'bonusOnSale')::boolean, bonus_on_sale);
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id, changes)
        VALUES (actor, 'sale_rules.updated', gen_random_uuid(), correlation, body);
    RETURN admin_sales_document()->'rules';
EXCEPTION
    WHEN check_violation OR invalid_text_representation THEN
        RETURN jsonb_build_object('failure', 'CONFLICT');
END
$$;
