-- Hive systems and the product variants that fit them (ADR 0014).
-- The systems are a rule of the shop, not a reference staff edit: a frame size
-- decides what fits, and a new system comes with its own migration.
CREATE TABLE hive_systems (
    code text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,31}$'),
    position smallint NOT NULL UNIQUE,
    name_ru text NOT NULL,
    name_ro text NOT NULL,
    frame_width_mm smallint NOT NULL CHECK (frame_width_mm > 0),
    frame_height_mm smallint NOT NULL CHECK (frame_height_mm > 0),
    -- NULL: the system has no honey supers (a horizontal hive grows sideways).
    super_frame_height_mm smallint CHECK (super_frame_height_mm > 0)
);

INSERT INTO hive_systems VALUES
    ('dadant', 1, 'Дадан', 'Dadant', 435, 300, 145),
    ('langstroth', 2, 'Рута', 'Langstroth', 435, 230, 145),
    ('horizontal', 3, 'Лежак', 'Stup orizontal', 435, 300, NULL);

-- A variant without rows fits any hive (a smoker, gloves, a honey tank).
CREATE TABLE variant_hive_systems (
    variant_id uuid NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
    system_code text NOT NULL REFERENCES hive_systems(code),
    PRIMARY KEY (variant_id, system_code)
);
CREATE INDEX variant_hive_systems_system ON variant_hive_systems(system_code);

-- The hive filter of the public catalog: a product fits a system when one of its
-- active variants is made for it, or when none of them is made for a particular
-- system at all.
CREATE FUNCTION product_fits_hive(product_key uuid, system text) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT system = ''
        OR EXISTS (
            SELECT 1 FROM product_variants v JOIN variant_hive_systems h ON h.variant_id = v.id
            WHERE v.product_id = product_key AND v.active AND h.system_code = system)
        OR NOT EXISTS (
            SELECT 1 FROM product_variants v JOIN variant_hive_systems h ON h.variant_id = v.id
            WHERE v.product_id = product_key AND v.active)
$$;

-- Every variant lists the systems it fits, in the order of the systems.
CREATE OR REPLACE FUNCTION catalog_document(product_key uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
   'id', p.id, 'slug', p.slug, 'status', p.status, 'revision', p.revision,
   'brandId', p.brand_id,
   'categoryIds', COALESCE((SELECT jsonb_agg(category_id ORDER BY category_id) FROM product_categories WHERE product_id=p.id), '[]'),
   'translations', COALESCE((SELECT jsonb_object_agg(locale, jsonb_build_object('name',name,'description',description,'seoTitle',seo_title,'seoDescription',seo_description)) FROM product_translations WHERE product_id=p.id), '{}'),
   'variants', COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'sku',v.sku,'name',v.name,'priceMinor',v.price_minor,'currency',v.currency,'active',v.active,
     'sale',variant_sale_document(v.id),
     'attributes',COALESCE((SELECT jsonb_object_agg(attribute_code,value) FROM product_attribute_values WHERE variant_id=v.id),'{}'),
     'hiveSystems',COALESCE((SELECT jsonb_agg(h.code ORDER BY h.position) FROM variant_hive_systems vh JOIN hive_systems h ON h.code=vh.system_code WHERE vh.variant_id=v.id),'[]')) ORDER BY v.sku)
     FROM product_variants v WHERE v.product_id=p.id), '[]'),
   'images', COALESCE((SELECT jsonb_agg(jsonb_build_object('id',media_id,'url','/api/v1/media/'||media_id||'/640.webp','srcSet','/api/v1/media/'||media_id||'/320.webp 320w, /api/v1/media/'||media_id||'/640.webp 640w, /api/v1/media/'||media_id||'/1280.webp 1280w') ORDER BY position) FROM product_images WHERE product_id=p.id), '[]')
 ) FROM products p WHERE p.id=product_key
$$;

-- The draft of a variant may name its systems; without the key it fits any hive.
-- An unknown system is a foreign key violation, which catalog_save already
-- answers with INVALID_REFERENCE.
CREATE OR REPLACE FUNCTION catalog_save(body jsonb, actor uuid, correlation uuid, target uuid DEFAULT NULL, expected integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  product_key uuid := COALESCE(target, gen_random_uuid());
  previous jsonb;
  item jsonb;
  variant_key uuid;
  retained uuid[] := ARRAY[]::uuid[];
BEGIN
  IF target IS NOT NULL THEN
    PERFORM 1 FROM products WHERE id=target FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('failure','NOT_FOUND'); END IF;
    SELECT catalog_document(target) INTO previous;
    IF (previous->>'revision')::integer IS DISTINCT FROM expected THEN
      RETURN jsonb_build_object('failure','REVISION_CONFLICT');
    END IF;
    UPDATE products SET slug=body->>'slug', brand_id=(body->>'brandId')::uuid,
      status=body->>'status', revision=revision+1, updated_at=now() WHERE id=target;
  ELSE
    INSERT INTO products(id,slug,brand_id,status)
      VALUES(product_key,body->>'slug',(body->>'brandId')::uuid,body->>'status');
  END IF;
  DELETE FROM product_categories WHERE product_id=product_key;
  INSERT INTO product_categories SELECT product_key, value::uuid FROM jsonb_array_elements_text(body->'categoryIds');
  DELETE FROM product_translations WHERE product_id=product_key;
  INSERT INTO product_translations(product_id,locale,name,description,seo_title,seo_description)
    SELECT product_key,key,value->>'name',value->>'description',value->>'seoTitle',value->>'seoDescription'
    FROM jsonb_each(body->'translations');
  FOR item IN SELECT value FROM jsonb_array_elements(body->'variants') LOOP
    variant_key := COALESCE((item->>'id')::uuid,gen_random_uuid());
    IF item ? 'id' AND NOT EXISTS(SELECT 1 FROM product_variants WHERE id=variant_key AND product_id=product_key) THEN
      RAISE EXCEPTION 'Invalid variant identity' USING ERRCODE='22023';
    END IF;
    INSERT INTO product_variants(id,product_id,sku,name,price_minor,active)
      VALUES(variant_key,product_key,item->>'sku',item->>'name',(item->>'priceMinor')::bigint,(item->>'active')::boolean)
      ON CONFLICT(id) DO UPDATE SET sku=excluded.sku,name=excluded.name,price_minor=excluded.price_minor,active=excluded.active;
    retained := array_append(retained,variant_key);
    DELETE FROM product_attribute_values WHERE variant_id=variant_key;
    INSERT INTO product_attribute_values SELECT variant_key,key,value FROM jsonb_each_text(item->'attributes');
    DELETE FROM variant_hive_systems WHERE variant_id=variant_key;
    INSERT INTO variant_hive_systems(variant_id,system_code)
      SELECT DISTINCT variant_key,value FROM jsonb_array_elements_text(COALESCE(item->'hiveSystems','[]'));
  END LOOP;
  UPDATE product_variants SET active=false WHERE product_id=product_key AND NOT(id=ANY(retained));
  DELETE FROM product_images WHERE product_id=product_key;
  INSERT INTO product_images(product_id,media_id,position)
    SELECT product_key,value::uuid,(ordinality-1)::integer FROM jsonb_array_elements_text(body->'mediaIds') WITH ORDINALITY;
  INSERT INTO audit_logs(actor_id,action,entity_id,request_id,changes)
    VALUES(actor,CASE WHEN target IS NULL THEN 'product.created' ELSE 'product.updated' END,product_key,correlation,
      jsonb_build_object('oldRevision',previous->'revision','newRevision',(SELECT revision FROM products WHERE id=product_key),'status',body->'status'));
  RETURN catalog_document(product_key);
EXCEPTION
  WHEN unique_violation THEN RETURN jsonb_build_object('failure','DUPLICATE_SLUG_OR_SKU');
  WHEN foreign_key_violation OR check_violation OR invalid_text_representation OR invalid_parameter_value
    THEN RETURN jsonb_build_object('failure','INVALID_REFERENCE');
END
$$;
