-- Loyalty, stage two: bonus points, 1 point = 1 lei. Points come for received
-- orders, for signing up and from staff; a customer can pay part of an order with
-- them. Every change is an entry; points expire lot by lot, oldest spent first.

ALTER TABLE shop_settings
    ADD COLUMN bonus_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN bonus_earn_percent integer NOT NULL DEFAULT 3 CHECK (bonus_earn_percent BETWEEN 0 AND 50),
    ADD COLUMN bonus_pay_percent integer NOT NULL DEFAULT 30 CHECK (bonus_pay_percent BETWEEN 0 AND 100),
    ADD COLUMN bonus_signup_points integer NOT NULL DEFAULT 100 CHECK (bonus_signup_points BETWEEN 0 AND 100000),
    -- 0 means points never expire.
    ADD COLUMN bonus_expire_months integer NOT NULL DEFAULT 12 CHECK (bonus_expire_months BETWEEN 0 AND 120),
    -- Points paid for a part of the order do not earn new points.
    ADD COLUMN bonus_exclude_paid boolean NOT NULL DEFAULT true;

-- The customer's choice in checkout waits on the cart until the order is placed.
ALTER TABLE customer_carts ADD COLUMN use_bonus boolean NOT NULL DEFAULT false;

ALTER TABLE orders
    ADD COLUMN bonus_spent_minor bigint NOT NULL DEFAULT 0 CHECK (bonus_spent_minor >= 0),
    ADD CHECK (discount_minor + bonus_spent_minor <= items_total_minor);

CREATE TABLE bonus_entries (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('signup', 'earn', 'spend', 'refund', 'manual')),
    points integer NOT NULL CHECK (points <> 0),
    reason text CHECK (length(reason) BETWEEN 1 AND 200),
    order_id uuid REFERENCES orders(id),
    actor_id uuid REFERENCES users(id),
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bonus_entries_customer_idx ON bonus_entries (customer_id, created_at, id);
-- An order earns, spends and refunds at most once.
CREATE UNIQUE INDEX bonus_entries_order_once ON bonus_entries (order_id, kind) WHERE order_id IS NOT NULL;

CREATE FUNCTION bonus_expiry() RETURNS timestamptz LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN bonus_expire_months = 0 THEN NULL
                ELSE now() + make_interval(months => bonus_expire_months) END
    FROM shop_settings
$$;

-- Points left now: every spending takes from the oldest lot still alive at that moment.
CREATE FUNCTION bonus_balance(customer uuid) RETURNS integer LANGUAGE plpgsql STABLE AS $$
DECLARE
    entry bonus_entries;
    amounts integer[] := '{}';
    expiries timestamptz[] := '{}';
    need integer;
    take integer;
    total integer := 0;
BEGIN
    FOR entry IN SELECT * FROM bonus_entries WHERE customer_id = customer ORDER BY created_at, id LOOP
        IF entry.points > 0 THEN
            amounts := amounts || entry.points;
            expiries := expiries || entry.expires_at;
        ELSE
            need := -entry.points;
            FOR i IN 1 .. COALESCE(array_length(amounts, 1), 0) LOOP
                EXIT WHEN need = 0;
                IF amounts[i] > 0 AND (expiries[i] IS NULL OR expiries[i] > entry.created_at) THEN
                    take := LEAST(amounts[i], need);
                    amounts[i] := amounts[i] - take;
                    need := need - take;
                END IF;
            END LOOP;
        END IF;
    END LOOP;
    FOR i IN 1 .. COALESCE(array_length(amounts, 1), 0) LOOP
        IF expiries[i] IS NULL OR expiries[i] > now() THEN total := total + amounts[i]; END IF;
    END LOOP;
    RETURN total;
END
$$;

-- How many points this cart may take: up to the share of the order set by the shop.
CREATE FUNCTION bonus_usable(customer uuid, payable_minor bigint) RETURNS integer LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN NOT s.bonus_enabled THEN 0
                ELSE LEAST(bonus_balance(customer),
                           (payable_minor * s.bonus_pay_percent / 100 / 100)::integer) END
    FROM shop_settings s
$$;

-- What the customer pays for goods: the base of every total.
CREATE FUNCTION order_goods_minor(o orders) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
    SELECT o.items_total_minor - o.discount_minor - o.bonus_spent_minor
$$;

-- ─── Triggers: spend on placing, earn on receiving, refund on cancelling ────

CREATE FUNCTION orders_apply_points() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    wanted boolean;
    usable integer;
BEGIN
    SELECT use_bonus INTO wanted FROM customer_carts WHERE user_id = NEW.customer_id;
    IF COALESCE(wanted, false) THEN
        usable := bonus_usable(NEW.customer_id, NEW.items_total_minor - NEW.discount_minor);
        IF usable > 0 THEN NEW.bonus_spent_minor := usable::bigint * 100; END IF;
    END IF;
    RETURN NEW;
END
$$;
-- Fires after orders_apply_loyalty (names sort), so the level discount is known.
CREATE TRIGGER orders_apply_points BEFORE INSERT ON orders
    FOR EACH ROW EXECUTE FUNCTION orders_apply_points();

CREATE FUNCTION orders_record_points() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.bonus_spent_minor > 0 THEN
        INSERT INTO bonus_entries(customer_id, kind, points, order_id)
            VALUES (NEW.customer_id, 'spend', -(NEW.bonus_spent_minor / 100)::integer, NEW.id);
    END IF;
    UPDATE customer_carts SET use_bonus = false WHERE user_id = NEW.customer_id;
    RETURN NEW;
END
$$;
CREATE TRIGGER orders_record_points AFTER INSERT ON orders
    FOR EACH ROW EXECUTE FUNCTION orders_record_points();

CREATE FUNCTION orders_settle_points() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    s shop_settings;
    base bigint;
    earned integer;
BEGIN
    SELECT * INTO s FROM shop_settings;
    IF NEW.status = 'completed' AND s.bonus_enabled THEN
        base := NEW.items_total_minor - NEW.discount_minor
                - CASE WHEN s.bonus_exclude_paid THEN NEW.bonus_spent_minor ELSE 0 END;
        earned := (base * s.bonus_earn_percent / 100 / 100)::integer;
        IF earned > 0 THEN
            INSERT INTO bonus_entries(customer_id, kind, points, order_id, expires_at)
                VALUES (NEW.customer_id, 'earn', earned, NEW.id, bonus_expiry())
                ON CONFLICT DO NOTHING;
        END IF;
    ELSIF NEW.status = 'cancelled' AND NEW.bonus_spent_minor > 0 THEN
        -- Spent points come back even if the programme was switched off meanwhile.
        INSERT INTO bonus_entries(customer_id, kind, points, order_id, expires_at)
            VALUES (NEW.customer_id, 'refund', (NEW.bonus_spent_minor / 100)::integer, NEW.id, bonus_expiry())
            ON CONFLICT DO NOTHING;
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER orders_settle_points AFTER UPDATE OF status ON orders
    FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
    EXECUTE FUNCTION orders_settle_points();

CREATE FUNCTION customers_welcome_points() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    s shop_settings;
BEGIN
    SELECT * INTO s FROM shop_settings;
    IF NEW.role_code = 'CUSTOMER' AND s.bonus_enabled AND s.bonus_signup_points > 0 THEN
        INSERT INTO bonus_entries(customer_id, kind, points, expires_at)
            VALUES (NEW.user_id, 'signup', s.bonus_signup_points, bonus_expiry());
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER customers_welcome_points AFTER INSERT ON user_roles
    FOR EACH ROW EXECUTE FUNCTION customers_welcome_points();

-- ─── Customer ───────────────────────────────────────────────────────────────

CREATE FUNCTION bonus_customer_document(customer uuid, payable_minor bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'enabled',     s.bonus_enabled,
        'balance',     bonus_balance(customer),
        'usable',      bonus_usable(customer, payable_minor),
        'use',         COALESCE((SELECT use_bonus FROM customer_carts WHERE user_id = customer), false),
        'earnPercent', s.bonus_earn_percent
    )
    FROM shop_settings s
$$;

CREATE FUNCTION checkout_use_bonus(customer uuid, wanted boolean) RETURNS void LANGUAGE sql AS $$
    INSERT INTO customer_carts(user_id, use_bonus) VALUES (customer, wanted)
    ON CONFLICT (user_id) DO UPDATE SET use_bonus = EXCLUDED.use_bonus, updated_at = now()
$$;

-- ─── Admin ──────────────────────────────────────────────────────────────────

CREATE FUNCTION admin_bonus_document() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'enabled',       bonus_enabled,
        'earnPercent',   bonus_earn_percent,
        'payPercent',    bonus_pay_percent,
        'signupPoints',  bonus_signup_points,
        'expireMonths',  bonus_expire_months,
        'excludePaid',   bonus_exclude_paid
    )
    FROM shop_settings
$$;

CREATE FUNCTION admin_bonus_save(body jsonb, actor uuid, correlation uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
    UPDATE shop_settings SET
        bonus_enabled       = (body->>'enabled')::boolean,
        bonus_earn_percent  = (body->>'earnPercent')::integer,
        bonus_pay_percent   = (body->>'payPercent')::integer,
        bonus_signup_points = (body->>'signupPoints')::integer,
        bonus_expire_months = (body->>'expireMonths')::integer,
        bonus_exclude_paid  = (body->>'excludePaid')::boolean,
        updated_at = now();
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id, changes)
        VALUES (actor, 'bonus_settings.updated', gen_random_uuid(), correlation, body);
    RETURN admin_bonus_document();
EXCEPTION
    WHEN check_violation OR invalid_text_representation THEN
        RETURN jsonb_build_object('failure', 'CONFLICT');
END
$$;

-- Customers by email, or by the phone and name from their orders.
CREATE FUNCTION admin_bonus_customers(search text) RETURNS jsonb LANGUAGE sql STABLE AS $$
    WITH terms AS (
        SELECT NULLIF(trim(search), '') AS text,
               NULLIF(ltrim(regexp_replace(COALESCE(search, ''), '[^0-9]', '', 'g'), '0'), '') AS digits
    ), found AS (
        SELECT u.id, u.email,
               (SELECT o.recipient_name FROM orders o WHERE o.customer_id = u.id
                ORDER BY o.created_at DESC LIMIT 1) AS name,
               (SELECT o.phone FROM orders o WHERE o.customer_id = u.id
                ORDER BY o.created_at DESC LIMIT 1) AS phone
        FROM users u, terms t
        WHERE t.text IS NOT NULL
          AND EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role_code = 'CUSTOMER')
          AND (u.email ILIKE '%' || replace(replace(replace(t.text, '\', '\\'), '%', '\%'), '_', '\_') || '%'
               OR (length(t.digits) >= 3 AND EXISTS (
                   SELECT 1 FROM orders o WHERE o.customer_id = u.id AND o.phone LIKE '%' || t.digits || '%')))
        ORDER BY u.email
        LIMIT 8
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', f.id, 'email', f.email, 'name', f.name, 'phone', f.phone,
        'balance', bonus_balance(f.id)
    ) ORDER BY f.email), '[]'::jsonb)
    FROM found f
$$;

CREATE FUNCTION admin_bonus_adjust(customer uuid, points integer, reason text, actor uuid, correlation uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id = customer AND role_code = 'CUSTOMER') THEN
        RETURN jsonb_build_object('failure', 'NOT_FOUND');
    END IF;
    IF points < 0 AND bonus_balance(customer) + points < 0 THEN
        RETURN jsonb_build_object('failure', 'NOT_ENOUGH_POINTS');
    END IF;
    INSERT INTO bonus_entries(customer_id, kind, points, reason, actor_id, expires_at)
        VALUES (customer, 'manual', points, reason, actor,
                CASE WHEN points > 0 THEN bonus_expiry() END);
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id, changes)
        VALUES (actor, 'bonus.adjusted', customer, correlation,
                jsonb_build_object('points', points, 'reason', reason));
    RETURN jsonb_build_object('balance', bonus_balance(customer));
END
$$;

-- ─── Totals: goods minus level discount minus points ────────────────────────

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
                'discountMinor',      o.discount_minor + o.bonus_spent_minor,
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
                'discountMinor',      o.discount_minor + o.bonus_spent_minor,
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

CREATE OR REPLACE FUNCTION checkout_document(customer uuid, language text) RETURNS jsonb LANGUAGE sql STABLE AS $$
    WITH total AS (
        SELECT COALESCE((
            SELECT sum(v.price_minor * ci.quantity)
            FROM customer_carts c
            JOIN customer_cart_items ci ON ci.cart_id = c.id
            JOIN product_variants v ON v.id = ci.variant_id
            WHERE c.user_id = customer
        ), 0)::bigint AS minor
    ), level AS (
        SELECT loyalty_customer_document(customer, language, total.minor) AS doc FROM total
    )
    SELECT jsonb_build_object(
        'cart',              customer_cart_document(customer, language),
        'itemsTotalMinor',   total.minor,
        'level',             level.doc,
        'bonus',             bonus_customer_document(customer,
                                 total.minor - (level.doc->>'discountMinor')::bigint),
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
    FROM total, level
$$;
