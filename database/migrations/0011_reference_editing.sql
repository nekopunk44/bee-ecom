-- References in the admin are edited in place: every row shows how many products
-- use it, names and addresses change, and an unused reference can be deleted.

CREATE FUNCTION admin_references_document() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'categories', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id',       c.id,
                'slug',     c.slug,
                'nameRu',   ru.name,
                'nameRo',   COALESCE(ro.name, ''),
                'products', (SELECT count(*) FROM product_categories pc WHERE pc.category_id = c.id)
            ) ORDER BY ru.name, c.id)
            FROM categories c
            JOIN category_translations ru ON ru.category_id = c.id AND ru.locale = 'ru'
            LEFT JOIN category_translations ro ON ro.category_id = c.id AND ro.locale = 'ro'
        ), '[]'::jsonb),
        'brands', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id',       b.id,
                'slug',     b.slug,
                'name',     b.name,
                'products', (SELECT count(*) FROM products p WHERE p.brand_id = b.id)
            ) ORDER BY b.name, b.id)
            FROM brands b
        ), '[]'::jsonb),
        'attributes', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'code',     a.code,
                'nameRu',   a.name_ru,
                'nameRo',   a.name_ro,
                'unit',     a.unit,
                'products', (SELECT count(DISTINCT v.product_id)
                             FROM product_attribute_values av
                             JOIN product_variants v ON v.id = av.variant_id
                             WHERE av.attribute_code = a.code)
            ) ORDER BY a.code)
            FROM product_attributes a
        ), '[]'::jsonb)
    )
$$;

-- The service validates the fields; here only existence and uniqueness are left.
CREATE FUNCTION admin_reference_update(kind text, key text, body jsonb, actor uuid, correlation uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    found_key text;
BEGIN
    IF kind = 'categories' THEN
        UPDATE categories SET slug = body->>'slug' WHERE id = key::uuid RETURNING id::text INTO found_key;
        IF found_key IS NULL THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
        INSERT INTO category_translations(category_id, locale, name)
            VALUES (key::uuid, 'ru', body->>'nameRu'), (key::uuid, 'ro', body->>'nameRo')
            ON CONFLICT (category_id, locale) DO UPDATE SET name = EXCLUDED.name;
    ELSIF kind = 'brands' THEN
        UPDATE brands SET slug = body->>'slug', name = body->>'name'
            WHERE id = key::uuid RETURNING id::text INTO found_key;
    ELSE
        UPDATE product_attributes
            SET name_ru = body->>'nameRu', name_ro = body->>'nameRo', unit = COALESCE(body->>'unit', '')
            WHERE code = key RETURNING code INTO found_key;
    END IF;
    IF found_key IS NULL THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id, changes)
        VALUES (actor, CASE kind WHEN 'categories' THEN 'category' WHEN 'brands' THEN 'brand'
                                 ELSE 'attribute' END || '.updated',
                CASE WHEN kind = 'attributes' THEN gen_random_uuid() ELSE key::uuid END,
                correlation, body || jsonb_build_object('key', key));
    RETURN jsonb_build_object('id', found_key);
EXCEPTION
    WHEN unique_violation OR check_violation THEN
        RETURN jsonb_build_object('failure', 'CONFLICT');
END
$$;

-- Deleting is allowed only while nothing uses the reference: products keep their
-- categories, brand and attribute values intact.
CREATE FUNCTION admin_reference_delete(kind text, key text, actor uuid, correlation uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
    found_key text;
BEGIN
    IF kind = 'categories' THEN
        IF EXISTS (SELECT 1 FROM product_categories WHERE category_id = key::uuid)
           OR EXISTS (SELECT 1 FROM categories WHERE parent_id = key::uuid) THEN
            RETURN jsonb_build_object('failure', 'IN_USE');
        END IF;
        DELETE FROM category_translations WHERE category_id = key::uuid;
        DELETE FROM categories WHERE id = key::uuid RETURNING id::text INTO found_key;
    ELSIF kind = 'brands' THEN
        IF EXISTS (SELECT 1 FROM products WHERE brand_id = key::uuid) THEN
            RETURN jsonb_build_object('failure', 'IN_USE');
        END IF;
        DELETE FROM brands WHERE id = key::uuid RETURNING id::text INTO found_key;
    ELSE
        IF EXISTS (SELECT 1 FROM product_attribute_values WHERE attribute_code = key) THEN
            RETURN jsonb_build_object('failure', 'IN_USE');
        END IF;
        DELETE FROM product_attributes WHERE code = key RETURNING code INTO found_key;
    END IF;
    IF found_key IS NULL THEN RETURN jsonb_build_object('failure', 'NOT_FOUND'); END IF;
    INSERT INTO audit_logs(actor_id, action, entity_id, request_id, changes)
        VALUES (actor, CASE kind WHEN 'categories' THEN 'category' WHEN 'brands' THEN 'brand'
                                 ELSE 'attribute' END || '.deleted',
                CASE WHEN kind = 'attributes' THEN gen_random_uuid() ELSE key::uuid END,
                correlation, jsonb_build_object('key', key));
    RETURN jsonb_build_object('deleted', true);
END
$$;
