-- Commerce: online payment. A customer may pay an order online instead of on delivery.
-- The payment waits for a set time; a failed attempt can be repeated; an order still unpaid
-- when the time runs out is cancelled and its stock goes back. A paid order that is
-- cancelled is refunded. The provider is a shop setting: 'test' is a stand-in bank page
-- that lets the whole flow be checked before a real acquirer is connected.

ALTER TABLE orders DROP CONSTRAINT orders_payment_method_check;
ALTER TABLE orders ADD CONSTRAINT orders_payment_method_check
    CHECK (payment_method IN ('on_delivery', 'online'));

ALTER TABLE shop_settings
    ADD COLUMN online_payment boolean NOT NULL DEFAULT true,
    ADD COLUMN payment_provider text NOT NULL DEFAULT 'test' CHECK (payment_provider IN ('test')),
    ADD COLUMN payment_minutes integer NOT NULL DEFAULT 30 CHECK (payment_minutes BETWEEN 5 AND 1440);

-- One payment per online order. A failed attempt goes back to 'pending' on retry.
CREATE TABLE payments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
    provider text NOT NULL,
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'paid', 'failed', 'expired', 'refunded')),
    amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
    currency text NOT NULL DEFAULT 'MDL' CHECK (currency = 'MDL'),
    -- The delivery price was known when the order was placed, so it is inside the amount.
    covers_delivery boolean NOT NULL,
    attempts integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
    provider_ref text,
    expires_at timestamptz NOT NULL,
    paid_at timestamptz,
    refunded_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_waiting ON payments(expires_at) WHERE status IN ('pending', 'failed');

CREATE FUNCTION payment_document(p payments) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN p.id IS NULL THEN 'null'::jsonb ELSE jsonb_build_object(
        'id',             p.id,
        'provider',       p.provider,
        'status',         p.status,
        'amountMinor',    p.amount_minor,
        'currency',       p.currency,
        'coversDelivery', p.covers_delivery,
        'attempts',       p.attempts,
        'expiresAt',      p.expires_at,
        'paidAt',         p.paid_at,
        'refundedAt',     p.refunded_at) END
$$;

-- Places the order as before and, for online payment, opens its payment. A replay with the
-- same idempotency key returns the same order and the same payment.
CREATE FUNCTION order_place_paid(customer uuid, correlation uuid, details jsonb, language text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    method text := COALESCE(details->>'paymentMethod', 'on_delivery');
    s shop_settings;
    doc jsonb;
    key uuid;
BEGIN
    IF method NOT IN ('on_delivery', 'online') THEN
        RETURN jsonb_build_object('failure', 'INVALID_PAYMENT');
    END IF;
    SELECT * INTO s FROM shop_settings;
    IF method = 'online' AND NOT s.online_payment THEN
        RETURN jsonb_build_object('failure', 'PAYMENT_UNAVAILABLE');
    END IF;
    doc := order_place(customer, correlation, details - 'paymentMethod', language);
    IF doc ? 'failure' OR method = 'on_delivery' THEN
        RETURN doc;
    END IF;
    key := (doc->>'id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM payments WHERE order_id = key) THEN
        UPDATE orders SET payment_method = 'online' WHERE id = key;
        INSERT INTO payments(order_id, provider, amount_minor, covers_delivery, expires_at)
        SELECT o.id, s.payment_provider,
               order_goods_minor(o) + COALESCE(o.delivery_price_minor, 0),
               o.delivery_price_minor IS NOT NULL,
               now() + make_interval(mins => s.payment_minutes)
        FROM orders o WHERE o.id = key;
    END IF;
    -- The API answers a replay with 200 instead of 201, so the flag must survive.
    RETURN order_document(key)
        || jsonb_build_object('replayed', COALESCE((doc->>'replayed')::boolean, false));
END
$$;

-- Staff do not confirm an online order before it is paid: the goods would be packed for
-- a customer who may never pay. Cancelling it stays possible.
CREATE FUNCTION order_transition_paid(actor uuid, order_key uuid, correlation uuid, change jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
    IF change->>'to' = 'confirmed' AND EXISTS (
        SELECT 1 FROM payments WHERE order_id = order_key AND status <> 'paid'
    ) THEN
        RETURN jsonb_build_object('failure', 'PAYMENT_NOT_PAID');
    END IF;
    RETURN order_transition(actor, order_key, correlation, change);
END
$$;

-- The stand-in bank: the customer pays or refuses on the test page.
CREATE FUNCTION customer_payment_test(customer uuid, order_key uuid, outcome text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    p payments;
BEGIN
    IF outcome NOT IN ('paid', 'failed') THEN
        RETURN jsonb_build_object('failure', 'INVALID_PAYMENT');
    END IF;
    SELECT pay.* INTO p FROM payments pay JOIN orders o ON o.id = pay.order_id
    WHERE pay.order_id = order_key AND o.customer_id = customer
    FOR UPDATE OF pay;
    IF p.id IS NULL THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
    IF p.provider <> 'test' THEN RETURN jsonb_build_object('failure', 'PAYMENT_PROVIDER'); END IF;
    IF p.status = 'paid' THEN RETURN order_document(order_key); END IF;
    IF p.status <> 'pending' THEN RETURN jsonb_build_object('failure', 'PAYMENT_NOT_PENDING'); END IF;
    IF p.expires_at < now() THEN RETURN jsonb_build_object('failure', 'PAYMENT_EXPIRED'); END IF;
    UPDATE payments SET
        status = outcome,
        paid_at = CASE WHEN outcome = 'paid' THEN now() END,
        provider_ref = 'test-' || substr(gen_random_uuid()::text, 1, 8),
        updated_at = now()
    WHERE id = p.id;
    IF outcome = 'paid' THEN
        INSERT INTO outbox_events(event_type, aggregate_id, payload)
            VALUES ('order.paid', order_key,
                    jsonb_build_object('orderId', order_key, 'amountMinor', p.amount_minor));
    END IF;
    RETURN order_document(order_key);
END
$$;

-- Another attempt after a refused payment, while the order still waits.
CREATE FUNCTION customer_payment_retry(customer uuid, order_key uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    p payments;
BEGIN
    SELECT pay.* INTO p FROM payments pay JOIN orders o ON o.id = pay.order_id
    WHERE pay.order_id = order_key AND o.customer_id = customer AND o.status = 'new'
    FOR UPDATE OF pay;
    IF p.id IS NULL THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
    IF p.status = 'pending' THEN RETURN order_document(order_key); END IF;
    IF p.status <> 'failed' THEN RETURN jsonb_build_object('failure', 'PAYMENT_NOT_PENDING'); END IF;
    IF p.expires_at < now() THEN RETURN jsonb_build_object('failure', 'PAYMENT_EXPIRED'); END IF;
    UPDATE payments SET status = 'pending', attempts = attempts + 1, updated_at = now() WHERE id = p.id;
    RETURN order_document(order_key);
END
$$;

-- Orders that were not paid in time are cancelled and their stock goes back. The worker
-- calls this in batches, like expired reservations.
CREATE FUNCTION payments_expire(batch integer) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
    item record;
    done integer := 0;
BEGIN
    FOR item IN
        SELECT pay.id, pay.order_id, o.customer_id, o.number
        FROM payments pay JOIN orders o ON o.id = pay.order_id
        WHERE pay.status IN ('pending', 'failed') AND pay.expires_at < now() AND o.status = 'new'
        ORDER BY pay.expires_at
        LIMIT batch
        FOR UPDATE OF pay, o SKIP LOCKED
    LOOP
        UPDATE payments SET status = 'expired', updated_at = now() WHERE id = item.id;
        PERFORM order_release_stock(item.order_id, item.customer_id, 'Order not paid in time');
        UPDATE orders SET status = 'cancelled', updated_at = now() WHERE id = item.order_id;
        INSERT INTO order_events(order_id, status, actor_id) VALUES (item.order_id, 'cancelled', item.customer_id);
        INSERT INTO outbox_events(event_type, aggregate_id, payload)
            VALUES ('order.cancelled', item.order_id,
                    jsonb_build_object('orderId', item.order_id, 'number', item.number, 'reason', 'not_paid'));
        done := done + 1;
    END LOOP;
    RETURN done;
END
$$;

-- A cancelled order closes its payment: a paid one is refunded, a waiting one expires.
-- The test provider refunds at once; a real one would confirm the refund later.
CREATE FUNCTION orders_close_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE payments SET
        status = CASE WHEN status = 'paid' THEN 'refunded' ELSE 'expired' END,
        refunded_at = CASE WHEN status = 'paid' THEN now() END,
        updated_at = now()
    WHERE order_id = NEW.id AND status IN ('paid', 'pending', 'failed');
    IF FOUND THEN
        INSERT INTO outbox_events(event_type, aggregate_id, payload)
        SELECT 'order.refunded', NEW.id, jsonb_build_object('orderId', NEW.id, 'amountMinor', amount_minor)
        FROM payments WHERE order_id = NEW.id AND status = 'refunded';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER orders_close_payment AFTER UPDATE OF status ON orders
    FOR EACH ROW WHEN (NEW.status = 'cancelled' AND OLD.status <> 'cancelled')
    EXECUTE FUNCTION orders_close_payment();

-- ─── Documents ──────────────────────────────────────────────────────────────

-- An order carries its payment, or null when it is paid on delivery.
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
        'payment',            payment_document((SELECT p FROM payments p WHERE p.order_id = o.id)),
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

-- Order lists show whether an online order is paid.
CREATE OR REPLACE FUNCTION customer_orders_document(customer uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'items', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id',                 o.id,
                'number',             o.number,
                'status',             o.status,
                'paymentStatus',      (SELECT status FROM payments WHERE order_id = o.id),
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
                'paymentStatus',      (SELECT status FROM payments WHERE order_id = o.id),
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

-- Checkout says whether online payment is on.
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
        'onlinePayment',     (SELECT online_payment FROM shop_settings),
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
