-- Loyalty, stage three: promo codes. A code takes a percent or a sum off the order,
-- from a date, maybe until a date, from a minimum order, once or several times per
-- customer, maybe only on the first order. It either adds to the level discount or
-- replaces it. The whole price is now worked out by one function, cart_pricing,
-- for checkout and for the order alike.

CREATE TABLE promo_codes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{2,23}$'),
    kind text NOT NULL CHECK (kind IN ('percent', 'amount')),
    -- Percent from 1 to 90, or a sum in bani.
    value bigint NOT NULL CHECK (value > 0),
    min_order_minor bigint NOT NULL DEFAULT 0 CHECK (min_order_minor >= 0),
    per_customer integer CHECK (per_customer BETWEEN 1 AND 1000),
    first_order_only boolean NOT NULL DEFAULT false,
    with_level boolean NOT NULL DEFAULT true,
    starts_on date NOT NULL DEFAULT current_date,
    ends_on date,
    stopped_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (kind = 'amount' OR value BETWEEN 1 AND 90),
    CHECK (ends_on IS NULL OR ends_on >= starts_on)
);

ALTER TABLE customer_carts ADD COLUMN promo_code_id uuid REFERENCES promo_codes(id) ON DELETE SET NULL;

ALTER TABLE orders
    ADD COLUMN promo_code_id uuid REFERENCES promo_codes(id),
    ADD COLUMN promo_code text,
    ADD COLUMN promo_minor bigint NOT NULL DEFAULT 0 CHECK (promo_minor >= 0),
    ADD CHECK (discount_minor + bonus_spent_minor + promo_minor <= items_total_minor);

CREATE FUNCTION promo_status(p promo_codes) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN p.stopped_at IS NOT NULL OR (p.ends_on IS NOT NULL AND p.ends_on < current_date) THEN 'done'
        WHEN p.starts_on > current_date THEN 'soon'
        ELSE 'live'
    END
$$;

-- Why the code does not apply to this customer and cart, or NULL when it does.
CREATE FUNCTION promo_failure(customer uuid, p promo_codes, items_total bigint) RETURNS text
LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN promo_status(p) = 'soon' THEN 'NOT_STARTED'
        WHEN promo_status(p) = 'done' THEN 'EXPIRED'
        WHEN items_total < p.min_order_minor THEN 'MIN_ORDER'
        WHEN p.first_order_only AND EXISTS (
            SELECT 1 FROM orders o WHERE o.customer_id = customer AND o.status <> 'cancelled') THEN 'FIRST_ORDER'
        WHEN p.per_customer IS NOT NULL AND (
            SELECT count(*) FROM orders o
            WHERE o.customer_id = customer AND o.promo_code_id = p.id AND o.status <> 'cancelled'
        ) >= p.per_customer THEN 'USED_UP'
    END
$$;

-- The price, step by step: level discount, then the code, then points.
CREATE FUNCTION cart_pricing(customer uuid, language text, items_total bigint,
                             promo uuid, use_bonus boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
    level loyalty_levels;
    p promo_codes;
    level_minor bigint := 0;
    label text;
    promo_minor bigint := 0;
    failure text;
    base bigint;
    usable integer;
BEGIN
    level := loyalty_level_of(customer);
    IF level.id IS NOT NULL AND level.discount_percent > 0 THEN
        level_minor := items_total * level.discount_percent / 100;
        label := CASE WHEN language = 'ro' THEN level.name_ro ELSE level.name_ru END;
    END IF;
    IF promo IS NOT NULL THEN
        SELECT * INTO p FROM promo_codes WHERE id = promo;
        failure := CASE WHEN p.id IS NULL THEN 'NOT_FOUND'
                        ELSE promo_failure(customer, p, items_total) END;
        IF failure IS NULL THEN
            IF NOT p.with_level THEN
                level_minor := 0;
                label := NULL;
            END IF;
            base := items_total - level_minor;
            promo_minor := CASE WHEN p.kind = 'percent' THEN base * p.value / 100
                                ELSE LEAST(p.value, base) END;
        END IF;
    END IF;
    usable := bonus_usable(customer, items_total - level_minor - promo_minor);
    RETURN jsonb_build_object(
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

-- One trigger prices the order; the two from the earlier stages go.
DROP TRIGGER orders_apply_loyalty ON orders;
DROP TRIGGER orders_apply_points ON orders;
DROP FUNCTION orders_apply_loyalty();
DROP FUNCTION orders_apply_points();

CREATE FUNCTION orders_apply_pricing() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    cart customer_carts;
    price jsonb;
BEGIN
    SELECT * INTO cart FROM customer_carts WHERE user_id = NEW.customer_id;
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
CREATE TRIGGER orders_apply_pricing BEFORE INSERT ON orders
    FOR EACH ROW EXECUTE FUNCTION orders_apply_pricing();

-- After the order the cart forgets both the points choice and the code.
CREATE OR REPLACE FUNCTION orders_record_points() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.bonus_spent_minor > 0 THEN
        INSERT INTO bonus_entries(customer_id, kind, points, order_id)
            VALUES (NEW.customer_id, 'spend', -(NEW.bonus_spent_minor / 100)::integer, NEW.id);
    END IF;
    UPDATE customer_carts SET use_bonus = false, promo_code_id = NULL WHERE user_id = NEW.customer_id;
    RETURN NEW;
END
$$;

-- Points are earned on what was paid with money, now also after the code.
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
        earned := (base * s.bonus_earn_percent / 100 / 100)::integer;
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

-- Every total in every document goes through this.
CREATE OR REPLACE FUNCTION order_goods_minor(o orders) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
    SELECT o.items_total_minor - o.discount_minor - o.bonus_spent_minor - o.promo_minor
$$;

-- Spent on goods in received orders, after every discount: the level counts money.
CREATE OR REPLACE FUNCTION loyalty_spent_minor(customer uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT COALESCE(sum(o.items_total_minor - o.discount_minor - o.promo_minor), 0)::bigint
    FROM orders o, shop_settings s
    WHERE o.customer_id = customer
      AND o.status = 'completed'
      AND (s.loyalty_period = 'all' OR o.created_at >= now() - interval '12 months')
$$;

CREATE FUNCTION checkout_use_promo(customer uuid, code_text text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    found uuid;
BEGIN
    IF code_text IS NOT NULL THEN
        SELECT id INTO found FROM promo_codes WHERE code = upper(trim(code_text));
        IF found IS NULL THEN RETURN jsonb_build_object('failure', 'PROMO_NOT_FOUND'); END IF;
    END IF;
    INSERT INTO customer_carts(user_id, promo_code_id) VALUES (customer, found)
    ON CONFLICT (user_id) DO UPDATE SET promo_code_id = EXCLUDED.promo_code_id, updated_at = now();
    RETURN jsonb_build_object('ok', true);
END
$$;

-- ─── Documents ──────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION checkout_document(customer uuid, language text) RETURNS jsonb LANGUAGE sql STABLE AS $$
    WITH total AS (
        SELECT COALESCE((
            SELECT sum(v.price_minor * ci.quantity)
            FROM customer_carts c
            JOIN customer_cart_items ci ON ci.cart_id = c.id
            JOIN product_variants v ON v.id = ci.variant_id
            WHERE c.user_id = customer
        ), 0)::bigint AS minor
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

CREATE OR REPLACE FUNCTION order_document(order_key uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'id',                 o.id,
        'number',             o.number,
        'status',             o.status,
        'createdAt',          o.created_at,
        'updatedAt',          o.updated_at,
        'deliveryMethod',     o.delivery_method,
        'warehouse',          CASE WHEN w.id IS NOT NULL
                                   THEN jsonb_build_object('id', w.id, 'name', w.name)
                                   ELSE 'null'::jsonb END,
        'recipientName',      o.recipient_name,
        'phone',              o.phone,
        'locality',           o.locality,
        'address',            o.address,
        'postalCode',         o.postal_code,
        'comment',            o.comment,
        'itemsTotalMinor',    o.items_total_minor,
        'discountMinor',      o.discount_minor,
        'discountLabel',      o.discount_label,
        'promoCode',          o.promo_code,
        'promoMinor',         o.promo_minor,
        'bonusMinor',         o.bonus_spent_minor,
        'deliveryPriceMinor', o.delivery_price_minor,
        'totalMinor',         CASE WHEN o.delivery_price_minor IS NOT NULL
                                   THEN order_goods_minor(o) + o.delivery_price_minor
                                   ELSE NULL END,
        'currency',           o.currency,
        'paymentMethod',      o.payment_method,
        'trackingNumber',     o.tracking_number,
        'items', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'variantId',      oi.variant_id,
                'productSlug',    oi.product_slug,
                'sku',            oi.sku,
                'name',           oi.name,
                'variantName',    oi.variant_name,
                'unitPriceMinor', oi.unit_price_minor,
                'quantity',       oi.quantity
            ) ORDER BY oi.product_slug, oi.sku)
            FROM order_items oi WHERE oi.order_id = o.id
        ), '[]'::jsonb),
        'history', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'status', oe.status,
                'at',     oe.created_at
            ) ORDER BY oe.id)
            FROM order_events oe WHERE oe.order_id = o.id
        ), '[]'::jsonb)
    )
    FROM orders o
    LEFT JOIN warehouses w ON w.id = o.warehouse_id
    WHERE o.id = order_key
$$;

CREATE OR REPLACE FUNCTION customer_orders_document(customer uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'items', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id',                 o.id,
                'number',             o.number,
                'status',             o.status,
                'createdAt',          o.created_at,
                'deliveryMethod',     o.delivery_method,
                'itemsTotalMinor',    o.items_total_minor,
                'discountMinor',      o.items_total_minor - order_goods_minor(o),
                'deliveryPriceMinor', o.delivery_price_minor,
                'totalMinor',         CASE WHEN o.delivery_price_minor IS NOT NULL
                                           THEN order_goods_minor(o) + o.delivery_price_minor
                                           ELSE NULL END,
                'currency',           o.currency,
                'quantity',           (SELECT sum(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id)
            ) ORDER BY o.created_at DESC)
            FROM (SELECT * FROM orders WHERE customer_id = customer ORDER BY created_at DESC LIMIT 50) o
        ), '[]'::jsonb)
    )
$$;

CREATE OR REPLACE FUNCTION admin_orders_document(filter_status text, search text,
                                      page_size integer, page_offset integer)
RETURNS jsonb LANGUAGE sql STABLE AS $$
    WITH terms AS (
        SELECT
            NULLIF(trim(search), '') AS text,
            -- «069 123 456» и «+373 69 123 456» ищут один и тот же номер.
            NULLIF(ltrim(regexp_replace(COALESCE(search, ''), '[^0-9]', '', 'g'), '0'), '') AS digits
    ), matched AS (
        SELECT o.*
        FROM orders o, terms t
        WHERE (filter_status IS NULL OR o.status = filter_status
               OR (filter_status = 'active' AND o.status IN ('confirmed', 'ready', 'shipped'))
               OR (filter_status = 'closed' AND o.status IN ('completed', 'cancelled')))
          AND (t.text IS NULL
               OR o.number ILIKE '%' || replace(replace(replace(t.text, '\', '\\'), '%', '\%'), '_', '\_') || '%'
               OR o.recipient_name ILIKE '%' || replace(replace(replace(t.text, '\', '\\'), '%', '\%'), '_', '\_') || '%'
               OR (length(t.digits) >= 3 AND o.phone LIKE '%' || t.digits || '%'))
    )
    SELECT jsonb_build_object(
        'total', (SELECT count(*) FROM matched),
        'counts', (
            SELECT jsonb_object_agg(s.status, (SELECT count(*) FROM orders o WHERE o.status = s.status))
            FROM unnest(ARRAY['new', 'confirmed', 'ready', 'shipped', 'completed', 'cancelled']) AS s(status)
        ),
        'items', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id',                 o.id,
                'number',             o.number,
                'status',             o.status,
                'createdAt',          o.created_at,
                'deliveryMethod',     o.delivery_method,
                'recipientName',      o.recipient_name,
                'phone',              o.phone,
                'itemsTotalMinor',    o.items_total_minor,
                'discountMinor',      o.items_total_minor - order_goods_minor(o),
                'deliveryPriceMinor', o.delivery_price_minor,
                'totalMinor',         CASE WHEN o.delivery_price_minor IS NOT NULL
                                           THEN order_goods_minor(o) + o.delivery_price_minor
                                           ELSE NULL END,
                'currency',           o.currency,
                'quantity',           (SELECT sum(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id)
            ) ORDER BY o.created_at DESC, o.id)
            FROM (
                SELECT * FROM matched
                ORDER BY created_at DESC, id
                LIMIT LEAST(GREATEST(COALESCE(page_size, 25), 1), 100)
                OFFSET GREATEST(COALESCE(page_offset, 0), 0)
            ) o
        ), '[]'::jsonb)
    )
$$;

-- ─── Admin ──────────────────────────────────────────────────────────────────

CREATE FUNCTION promo_document(p promo_codes) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'id',             p.id,
        'code',           p.code,
        'kind',           p.kind,
        'value',          p.value,
        'minOrderMinor',  p.min_order_minor,
        'perCustomer',    p.per_customer,
        'firstOrderOnly', p.first_order_only,
        'withLevel',      p.with_level,
        'startsOn',       p.starts_on,
        'endsOn',         p.ends_on,
        'status',         promo_status(p),
        'uses',           (SELECT count(*) FROM orders o WHERE o.promo_code_id = p.id AND o.status <> 'cancelled')
    )
$$;

CREATE FUNCTION admin_promos_document() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT COALESCE(jsonb_agg(promo_document(p)
               ORDER BY CASE promo_status(p) WHEN 'live' THEN 0 WHEN 'soon' THEN 1 ELSE 2 END,
                        p.starts_on DESC, p.code), '[]'::jsonb)
    FROM promo_codes p
$$;

-- key NULL creates a code. Saving a finished code with new dates starts it again.
CREATE FUNCTION admin_promo_save(key uuid, body jsonb, actor uuid, correlation uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    saved promo_codes;
BEGIN
    IF key IS NULL THEN
        INSERT INTO promo_codes(code, kind, value, min_order_minor, per_customer,
                                first_order_only, with_level, starts_on, ends_on)
        VALUES (upper(body->>'code'), body->>'kind', (body->>'value')::bigint,
                (body->>'minOrderMinor')::bigint, (body->>'perCustomer')::integer,
                (body->>'firstOrderOnly')::boolean, (body->>'withLevel')::boolean,
                (body->>'startsOn')::date, (body->>'endsOn')::date)
        RETURNING * INTO saved;
    ELSE
        UPDATE promo_codes SET
            code = upper(body->>'code'), kind = body->>'kind', value = (body->>'value')::bigint,
            min_order_minor = (body->>'minOrderMinor')::bigint,
            per_customer = (body->>'perCustomer')::integer,
            first_order_only = (body->>'firstOrderOnly')::boolean,
            with_level = (body->>'withLevel')::boolean,
            starts_on = (body->>'startsOn')::date, ends_on = (body->>'endsOn')::date,
            stopped_at = NULL
        WHERE id = key
        RETURNING * INTO saved;
        IF saved.id IS NULL THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
    END IF;
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id, changes)
        VALUES (actor, CASE WHEN key IS NULL THEN 'promo.created' ELSE 'promo.updated' END,
                saved.id, correlation, body);
    RETURN promo_document(saved);
EXCEPTION
    WHEN unique_violation OR check_violation OR invalid_datetime_format THEN
        RETURN jsonb_build_object('failure', 'CONFLICT');
END
$$;

CREATE FUNCTION admin_promo_stop(key uuid, actor uuid, correlation uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    saved promo_codes;
BEGIN
    UPDATE promo_codes SET stopped_at = now() WHERE id = key AND stopped_at IS NULL RETURNING * INTO saved;
    IF saved.id IS NULL THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id)
        VALUES (actor, 'promo.stopped', key, correlation);
    RETURN promo_document(saved);
END
$$;

-- A code that some order used stays: orders refer to it.
CREATE FUNCTION admin_promo_delete(key uuid, actor uuid, correlation uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM orders WHERE promo_code_id = key) THEN
        RETURN jsonb_build_object('failure', 'IN_USE');
    END IF;
    DELETE FROM promo_codes WHERE id = key;
    IF NOT FOUND THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id)
        VALUES (actor, 'promo.deleted', key, correlation);
    RETURN jsonb_build_object('deleted', true);
END
$$;
