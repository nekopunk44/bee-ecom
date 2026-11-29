-- Loyalty, stage one: customer levels. The more a customer has bought in received
-- orders, the higher the level and its discount on the whole order. The discount is
-- fixed on the order when it is placed, so later changes to levels never rewrite
-- old orders.

INSERT INTO permissions(code) VALUES ('loyalty.manage') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role_code, permission_code) VALUES
    ('ADMIN', 'loyalty.manage'), ('MANAGER', 'loyalty.manage')
    ON CONFLICT DO NOTHING;

CREATE TABLE loyalty_levels (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name_ru text NOT NULL CHECK (length(name_ru) BETWEEN 1 AND 60),
    name_ro text NOT NULL CHECK (length(name_ro) BETWEEN 1 AND 60),
    threshold_minor bigint NOT NULL UNIQUE
        CHECK (threshold_minor BETWEEN 0 AND 100000000000),
    discount_percent integer NOT NULL CHECK (discount_percent BETWEEN 0 AND 50)
);
-- Everyone starts here; the level with threshold 0 always exists.
INSERT INTO loyalty_levels(name_ru, name_ro, threshold_minor, discount_percent)
    VALUES ('Новичок', 'Începător', 0, 0);

ALTER TABLE shop_settings
    ADD COLUMN loyalty_period text NOT NULL DEFAULT 'all'
        CHECK (loyalty_period IN ('all', 'year'));

ALTER TABLE orders
    ADD COLUMN discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
    ADD COLUMN discount_label text CHECK (length(discount_label) BETWEEN 1 AND 60),
    ADD CHECK (discount_minor <= items_total_minor);

-- What the customer paid for goods in received orders, over the chosen period.
CREATE FUNCTION loyalty_spent_minor(customer uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT COALESCE(sum(o.items_total_minor - o.discount_minor), 0)::bigint
    FROM orders o, shop_settings s
    WHERE o.customer_id = customer
      AND o.status = 'completed'
      AND (s.loyalty_period = 'all' OR o.created_at >= now() - interval '12 months')
$$;

CREATE FUNCTION loyalty_level_of(customer uuid) RETURNS loyalty_levels LANGUAGE sql STABLE AS $$
    SELECT l.* FROM loyalty_levels l
    WHERE l.threshold_minor <= loyalty_spent_minor(customer)
    ORDER BY l.threshold_minor DESC
    LIMIT 1
$$;

-- The level, the discount it gives on the current cart and how far the next level is.
CREATE FUNCTION loyalty_customer_document(customer uuid, language text, items_total bigint)
RETURNS jsonb LANGUAGE sql STABLE AS $$
    WITH spent AS (SELECT loyalty_spent_minor(customer) AS minor),
    level AS (SELECT * FROM loyalty_level_of(customer)),
    upper AS (
        SELECT l.* FROM loyalty_levels l, spent
        WHERE l.threshold_minor > spent.minor
        ORDER BY l.threshold_minor LIMIT 1
    )
    SELECT jsonb_build_object(
        'name',            CASE WHEN language = 'ro' THEN level.name_ro ELSE level.name_ru END,
        'discountPercent', level.discount_percent,
        'discountMinor',   (items_total * level.discount_percent / 100)::bigint,
        'spentMinor',      spent.minor,
        'next', (SELECT jsonb_build_object(
                     'name', CASE WHEN language = 'ro' THEN upper.name_ro ELSE upper.name_ru END,
                     'discountPercent', upper.discount_percent,
                     'leftMinor', upper.threshold_minor - spent.minor)
                 FROM upper)
    )
    FROM spent, level
$$;

-- The discount is fixed when the order row is written: order_place stays as it is.
CREATE FUNCTION orders_apply_loyalty() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    level loyalty_levels;
BEGIN
    level := loyalty_level_of(NEW.customer_id);
    IF level.id IS NOT NULL AND level.discount_percent > 0 THEN
        NEW.discount_minor := NEW.items_total_minor * level.discount_percent / 100;
        NEW.discount_label := CASE WHEN NEW.language = 'ro' THEN level.name_ro ELSE level.name_ru END;
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER orders_apply_loyalty BEFORE INSERT ON orders
    FOR EACH ROW EXECUTE FUNCTION orders_apply_loyalty();

-- ─── Admin ──────────────────────────────────────────────────────────────────

CREATE FUNCTION admin_loyalty_document() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'period', (SELECT loyalty_period FROM shop_settings),
        'levels', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id',              l.id,
                'nameRu',          l.name_ru,
                'nameRo',          l.name_ro,
                'thresholdMinor',  l.threshold_minor,
                'discountPercent', l.discount_percent
            ) ORDER BY l.threshold_minor)
            FROM loyalty_levels l
        ), '[]'::jsonb)
    )
$$;

-- key NULL creates a level. The base level keeps threshold 0.
CREATE FUNCTION admin_loyalty_level_save(key uuid, body jsonb, actor uuid, correlation uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    saved uuid;
    base boolean;
BEGIN
    IF key IS NULL THEN
        IF (body->>'thresholdMinor')::bigint = 0 THEN
            RETURN jsonb_build_object('failure', 'CONFLICT');
        END IF;
        INSERT INTO loyalty_levels(name_ru, name_ro, threshold_minor, discount_percent)
            VALUES (body->>'nameRu', body->>'nameRo', (body->>'thresholdMinor')::bigint,
                    (body->>'discountPercent')::integer)
            RETURNING id INTO saved;
    ELSE
        SELECT threshold_minor = 0 INTO base FROM loyalty_levels WHERE id = key;
        IF base IS NULL THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
        IF base <> ((body->>'thresholdMinor')::bigint = 0) THEN
            RETURN jsonb_build_object('failure', 'BASE_LEVEL');
        END IF;
        UPDATE loyalty_levels
            SET name_ru = body->>'nameRu', name_ro = body->>'nameRo',
                threshold_minor = (body->>'thresholdMinor')::bigint,
                discount_percent = (body->>'discountPercent')::integer
            WHERE id = key RETURNING id INTO saved;
    END IF;
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id, changes)
        VALUES (actor, CASE WHEN key IS NULL THEN 'loyalty_level.created' ELSE 'loyalty_level.updated' END,
                saved, correlation, body);
    RETURN jsonb_build_object('id', saved);
EXCEPTION
    WHEN unique_violation OR check_violation THEN
        RETURN jsonb_build_object('failure', 'CONFLICT');
END
$$;

CREATE FUNCTION admin_loyalty_level_delete(key uuid, actor uuid, correlation uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    base boolean;
BEGIN
    SELECT threshold_minor = 0 INTO base FROM loyalty_levels WHERE id = key;
    IF base IS NULL THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
    IF base THEN RETURN jsonb_build_object('failure', 'BASE_LEVEL'); END IF;
    DELETE FROM loyalty_levels WHERE id = key;
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id)
        VALUES (actor, 'loyalty_level.deleted', key, correlation);
    RETURN jsonb_build_object('deleted', true);
END
$$;

CREATE FUNCTION admin_loyalty_period_save(period text, actor uuid, correlation uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
    IF period NOT IN ('all', 'year') THEN
        RETURN jsonb_build_object('failure', 'CONFLICT');
    END IF;
    UPDATE shop_settings SET loyalty_period = period, updated_at = now();
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id, changes)
        VALUES (actor, 'loyalty_period.updated', gen_random_uuid(), correlation,
                jsonb_build_object('period', period));
    RETURN admin_loyalty_document();
END
$$;

-- ─── Totals now subtract the discount ───────────────────────────────────────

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
        'deliveryPriceMinor', o.delivery_price_minor,
        'totalMinor',         CASE WHEN o.delivery_price_minor IS NOT NULL
                                   THEN o.items_total_minor - o.discount_minor + o.delivery_price_minor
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
                'discountMinor',      o.discount_minor,
                'deliveryPriceMinor', o.delivery_price_minor,
                'totalMinor',         CASE WHEN o.delivery_price_minor IS NOT NULL
                                           THEN o.items_total_minor - o.discount_minor + o.delivery_price_minor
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
                'discountMinor',      o.discount_minor,
                'deliveryPriceMinor', o.delivery_price_minor,
                'totalMinor',         CASE WHEN o.delivery_price_minor IS NOT NULL
                                           THEN o.items_total_minor - o.discount_minor + o.delivery_price_minor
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

-- Checkout tells the customer their level and what it takes off this cart.
CREATE OR REPLACE FUNCTION checkout_document(customer uuid, language text) RETURNS jsonb LANGUAGE sql STABLE AS $$
    WITH total AS (
        SELECT COALESCE((
            SELECT sum(v.price_minor * ci.quantity)
            FROM customer_carts c
            JOIN customer_cart_items ci ON ci.cart_id = c.id
            JOIN product_variants v ON v.id = ci.variant_id
            WHERE c.user_id = customer
        ), 0)::bigint AS minor
    )
    SELECT jsonb_build_object(
        'cart',              customer_cart_document(customer, language),
        'itemsTotalMinor',   total.minor,
        'level',             loyalty_customer_document(customer, language, total.minor),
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
    FROM total
$$;
