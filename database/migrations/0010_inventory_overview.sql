-- The stock screen in the admin: active products with their active variants and
-- what lies on each active warehouse, plus warehouse totals for the cards above
-- the table. Search looks at the Russian or Romanian name and at the SKU.
CREATE FUNCTION admin_inventory_document(search text, page_size integer, page_offset integer)
RETURNS jsonb LANGUAGE sql STABLE AS $$
    WITH term AS (
        SELECT CASE WHEN NULLIF(trim(search), '') IS NULL THEN NULL
                    ELSE '%' || replace(replace(replace(trim(search), '\', '\\'), '%', '\%'), '_', '\_') || '%'
               END AS needle
    ), matched AS (
        SELECT p.id,
               COALESCE((SELECT t.name FROM product_translations t
                         WHERE t.product_id = p.id AND t.locale = 'ru'), p.slug) AS name
        FROM products p, term
        WHERE p.status = 'active'
          AND EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.active)
          AND (term.needle IS NULL
               OR EXISTS (SELECT 1 FROM product_translations t
                          WHERE t.product_id = p.id AND t.name ILIKE term.needle)
               OR EXISTS (SELECT 1 FROM product_variants v
                          WHERE v.product_id = p.id AND v.active AND v.sku ILIKE term.needle))
    ), page AS (
        SELECT * FROM matched
        ORDER BY name, id
        LIMIT LEAST(GREATEST(COALESCE(page_size, 20), 1), 100)
        OFFSET GREATEST(COALESCE(page_offset, 0), 0)
    )
    SELECT jsonb_build_object(
        'warehouses', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id',        w.id,
                'code',      w.code,
                'name',      w.name,
                'onHand',    COALESCE((SELECT sum(b.on_hand) FROM inventory_balances b
                                       WHERE b.warehouse_id = w.id), 0),
                'reserved',  COALESCE((SELECT sum(b.reserved) FROM inventory_balances b
                                       WHERE b.warehouse_id = w.id), 0),
                'positions', (SELECT count(*) FROM inventory_balances b
                              WHERE b.warehouse_id = w.id AND b.on_hand > 0)
            ) ORDER BY w.code)
            FROM warehouses w WHERE w.active
        ), '[]'::jsonb),
        'total', (SELECT count(*) FROM matched),
        'items', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'productId', page.id,
                'name',      page.name,
                'image',     (SELECT '/api/v1/media/' || i.media_id || '/320.webp'
                              FROM product_images i WHERE i.product_id = page.id
                              ORDER BY i.position LIMIT 1),
                'variants',  (SELECT jsonb_agg(jsonb_build_object(
                                  'id',       v.id,
                                  'sku',      v.sku,
                                  'name',     v.name,
                                  'balances', COALESCE((
                                      SELECT jsonb_agg(jsonb_build_object(
                                          'warehouseId', b.warehouse_id,
                                          'onHand',      b.on_hand,
                                          'reserved',    b.reserved
                                      ) ORDER BY w.code)
                                      FROM inventory_balances b
                                      JOIN warehouses w ON w.id = b.warehouse_id AND w.active
                                      WHERE b.variant_id = v.id
                                  ), '[]'::jsonb)
                              ) ORDER BY v.sku)
                              FROM product_variants v
                              WHERE v.product_id = page.id AND v.active)
            ) ORDER BY page.name, page.id)
            FROM page
        ), '[]'::jsonb)
    )
$$;
