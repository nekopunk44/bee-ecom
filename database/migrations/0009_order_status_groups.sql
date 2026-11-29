-- The order queue in the admin shows four tabs: all, new, in progress and closed.
-- The list filter now also takes the two groups: «active» is confirmed, ready and
-- shipped; «closed» is completed and cancelled. Single statuses work as before.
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
                'deliveryPriceMinor', o.delivery_price_minor,
                'totalMinor',         CASE WHEN o.delivery_price_minor IS NOT NULL
                                           THEN o.items_total_minor + o.delivery_price_minor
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
