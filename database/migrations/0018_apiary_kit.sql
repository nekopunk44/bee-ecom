-- The apiary configurator (ADR 0015): the equipment for a number of colonies of
-- one hive system, chosen from the catalog within a budget. The rules are the
-- shop's, like the hive systems: staff only say which product fills which place.

-- A full hive takes this many frames; frames and super frames are bought for it.
ALTER TABLE hive_systems ADD COLUMN frames_per_hive smallint CHECK (frames_per_hive > 0);
UPDATE hive_systems SET frames_per_hive = CASE code
    WHEN 'dadant' THEN 12 WHEN 'langstroth' THEN 10 WHEN 'horizontal' THEN 20 END;
ALTER TABLE hive_systems ALTER COLUMN frames_per_hive SET NOT NULL;

-- A variant sold as a pack holds several units: ten frames in one box.
ALTER TABLE product_variants
    ADD COLUMN pack_size smallint NOT NULL DEFAULT 1 CHECK (pack_size BETWEEN 1 AND 1000);

-- The places of a beginner's apiary in the order they are filled. A required
-- place is what keeps bees at all; the others are bought while the budget lasts.
-- basis: colony counts units per colony, frame one unit per frame of every hive,
-- apiary units for the whole apiary.
CREATE TABLE apiary_slots (
    code text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,31}$'),
    position smallint NOT NULL UNIQUE,
    name_ru text NOT NULL,
    name_ro text NOT NULL,
    note_ru text NOT NULL,
    note_ro text NOT NULL,
    required boolean NOT NULL,
    basis text NOT NULL CHECK (basis IN ('colony', 'frame', 'apiary')),
    units smallint NOT NULL CHECK (units > 0),
    -- Only for systems with honey supers.
    supers_only boolean NOT NULL DEFAULT false,
    -- Bought only together with this place: super frames need supers.
    needs text REFERENCES apiary_slots(code)
);

INSERT INTO apiary_slots VALUES
    ('hive', 1, 'Улей', 'Stup',
     'Один улей или корпус на каждую семью.', 'Un stup sau un corp pentru fiecare familie.',
     true, 'colony', 1, false, NULL),
    ('frame', 2, 'Рамки гнезда', 'Rame de cuib',
     'Полный комплект рамок на каждый улей.', 'Un set complet de rame pentru fiecare stup.',
     true, 'frame', 1, false, NULL),
    ('foundation', 3, 'Вощина', 'Faguri artificiali',
     'Около килограмма на улей, чтобы пчёлы отстроили соты.', 'Cam un kilogram pe stup, ca albinele să clădească fagurii.',
     true, 'colony', 1, false, NULL),
    ('smoker', 4, 'Дымарь', 'Afumător',
     'Дым успокаивает пчёл при осмотре.', 'Fumul liniștește albinele la control.',
     true, 'apiary', 1, false, NULL),
    ('hive_tool', 5, 'Стамеска', 'Daltă apicolă',
     'Разделяет корпуса и поднимает рамки.', 'Desparte corpurile și ridică ramele.',
     true, 'apiary', 1, false, NULL),
    ('protection', 6, 'Защита лица', 'Protecția feței',
     'Сетка или куртка с сеткой защищают от ужалений.', 'Masca sau bluza cu mască protejează de înțepături.',
     true, 'apiary', 1, false, NULL),
    ('gloves', 7, 'Перчатки', 'Mănuși',
     'Новичку спокойнее работать в перчатках.', 'Un începător lucrează mai liniștit cu mănuși.',
     false, 'apiary', 1, false, NULL),
    ('feeder', 8, 'Кормушка', 'Hrănitor',
     'Подкормка сиропом весной и осенью.', 'Hrănire cu sirop primăvara și toamna.',
     false, 'colony', 1, false, NULL),
    ('feed', 9, 'Подкормка', 'Hrană',
     'Запас корма, если мёда на зиму мало.', 'O rezervă de hrană, dacă mierea pentru iarnă e puțină.',
     false, 'colony', 1, false, NULL),
    ('super', 10, 'Магазин', 'Magazin',
     'Надставка для мёда на каждый улей.', 'Un magazin pentru miere pe fiecare stup.',
     false, 'colony', 1, true, NULL),
    ('super_frame', 11, 'Магазинные рамки', 'Rame de magazin',
     'Полный комплект рамок на каждый магазин.', 'Un set complet de rame pentru fiecare magazin.',
     false, 'frame', 1, true, 'super'),
    ('extractor', 12, 'Медогонка', 'Extractor',
     'Откачивает мёд, не ломая соты.', 'Extrage mierea fără să strice fagurii.',
     false, 'apiary', 1, false, NULL),
    ('uncapping', 13, 'Нож для распечатывания', 'Cuțit de descăpăcit',
     'Снимает восковые крышечки перед откачкой.', 'Înlătură căpăcelele de ceară înainte de extragere.',
     false, 'apiary', 1, false, NULL),
    ('honey_tank', 14, 'Отстойник', 'Maturator',
     'Мёд в нём отстаивается и очищается от воска.', 'Mierea se limpezește în el și se curăță de ceară.',
     false, 'apiary', 1, false, NULL),
    ('swarm_box', 15, 'Роевня', 'Roiniță',
     'Чтобы поймать рой, если семья разделится.', 'Ca să prinzi roiul, dacă familia roiește.',
     false, 'apiary', 1, false, NULL);

-- The place a product fills; NULL keeps it out of the configurator.
ALTER TABLE products ADD COLUMN apiary_slot text REFERENCES apiary_slots(code);
CREATE INDEX products_apiary_slot ON products(apiary_slot) WHERE apiary_slot IS NOT NULL;

-- The cheapest way to fill one place: among active variants of active products of
-- that place which fit the system (or any hive) and are in stock for the whole
-- quantity, the one whose packs cost least. NULL when nothing qualifies.
CREATE FUNCTION apiary_pick(slot_code text, system text, colonies integer, language text)
RETURNS jsonb LANGUAGE sql STABLE AS $$
    WITH need AS (
        SELECT s.code, s.units * CASE s.basis
                WHEN 'colony' THEN colonies
                WHEN 'frame' THEN colonies * h.frames_per_hive
                ELSE 1 END AS units
        FROM apiary_slots s, hive_systems h
        WHERE s.code = slot_code AND h.code = system
    ), candidates AS (
        SELECT p.id AS product_id, p.slug, v.id AS variant_id, v.sku, v.name AS variant_name,
            v.pack_size, need.units,
            ((need.units + v.pack_size - 1) / v.pack_size)::integer AS packs,
            variant_unit_price(v.id) AS pack_price
        FROM need
        JOIN products p ON p.apiary_slot = need.code AND p.status = 'active'
        JOIN product_variants v ON v.product_id = p.id AND v.active
        WHERE NOT EXISTS (SELECT 1 FROM variant_hive_systems h WHERE h.variant_id = v.id)
           OR EXISTS (SELECT 1 FROM variant_hive_systems h WHERE h.variant_id = v.id AND h.system_code = system)
    )
    SELECT jsonb_build_object(
        'productId', c.product_id, 'slug', c.slug,
        'productName', (SELECT name FROM product_translations WHERE product_id = c.product_id AND locale = language),
        'image', (SELECT '/api/v1/media/' || media_id || '/320.webp' FROM product_images
                  WHERE product_id = c.product_id ORDER BY position LIMIT 1),
        'variantId', c.variant_id, 'sku', c.sku, 'variantName', c.variant_name,
        'units', c.units, 'packSize', c.pack_size, 'quantity', c.packs,
        'priceMinor', c.pack_price, 'totalMinor', c.packs * c.pack_price)
    FROM candidates c
    WHERE (SELECT COALESCE(sum(b.on_hand - b.reserved), 0) FROM inventory_balances b
           JOIN warehouses w ON w.id = b.warehouse_id AND w.active
           WHERE b.variant_id = c.variant_id) >= c.packs
    ORDER BY c.packs * c.pack_price, c.pack_size DESC, c.sku
    LIMIT 1
$$;

-- The kit itself. Required places come first and are always listed, so a short
-- budget shows what the apiary costs; the rest follow in their order and are
-- added while the budget lasts. Every place that is not in the kit says why:
-- owned, budget, unavailable, no_supers or needs. When the required places do
-- not fit, maxColonies is the largest number of colonies they fit for; complete
-- is false when a required place has nothing in stock.
CREATE FUNCTION apiary_kit(budget bigint, system text, colonies integer, owned text[], language text)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
    hive hive_systems;
    slot apiary_slots;
    pick jsonb;
    lines jsonb := '[]';
    skipped jsonb := '[]';
    chosen text[] := COALESCE(owned, '{}');
    required_total bigint := 0;
    total bigint := 0;
    complete boolean := true;
    fewer integer;
    fewer_total bigint;
    max_colonies integer;
BEGIN
    SELECT * INTO hive FROM hive_systems WHERE code = system;
    IF NOT FOUND THEN RETURN jsonb_build_object('failure', 'UNKNOWN_SYSTEM'); END IF;
    IF EXISTS (SELECT 1 FROM unnest(chosen) o WHERE NOT EXISTS (SELECT 1 FROM apiary_slots WHERE code = o)) THEN
        RETURN jsonb_build_object('failure', 'UNKNOWN_SLOT');
    END IF;
    FOR slot IN SELECT * FROM apiary_slots ORDER BY required DESC, position LOOP
        IF slot.code = ANY(COALESCE(owned, '{}')) THEN
            skipped := skipped || jsonb_build_object('slot', slot.code, 'reason', 'owned');
            CONTINUE;
        END IF;
        IF slot.supers_only AND hive.super_frame_height_mm IS NULL THEN
            skipped := skipped || jsonb_build_object('slot', slot.code, 'reason', 'no_supers');
            CONTINUE;
        END IF;
        IF slot.needs IS NOT NULL AND NOT slot.needs = ANY(chosen) THEN
            skipped := skipped || jsonb_build_object('slot', slot.code, 'reason', 'needs', 'needs', slot.needs);
            CONTINUE;
        END IF;
        pick := apiary_pick(slot.code, system, colonies, language);
        IF pick IS NULL THEN
            skipped := skipped || jsonb_build_object('slot', slot.code, 'reason', 'unavailable');
            complete := complete AND NOT slot.required;
            CONTINUE;
        END IF;
        IF NOT slot.required AND total + (pick->>'totalMinor')::bigint > budget THEN
            skipped := skipped || jsonb_build_object('slot', slot.code, 'reason', 'budget',
                'costMinor', (pick->>'totalMinor')::bigint);
            CONTINUE;
        END IF;
        lines := lines || (jsonb_build_object('slot', slot.code, 'basis', slot.basis) || pick);
        total := total + (pick->>'totalMinor')::bigint;
        IF slot.required THEN required_total := required_total + (pick->>'totalMinor')::bigint; END IF;
        chosen := array_append(chosen, slot.code);
    END LOOP;
    IF required_total > budget THEN
        max_colonies := 0;
        FOR fewer IN REVERSE colonies - 1 .. 1 LOOP
            SELECT sum((apiary_pick(s.code, system, fewer, language)->>'totalMinor')::bigint)
                INTO fewer_total
                FROM apiary_slots s
                WHERE s.required AND NOT s.code = ANY(COALESCE(owned, '{}'));
            IF fewer_total <= budget THEN max_colonies := fewer; EXIT; END IF;
        END LOOP;
    END IF;
    RETURN jsonb_build_object(
        'hiveSystem', jsonb_build_object('code', hive.code,
            'name', CASE WHEN language = 'ro' THEN hive.name_ro ELSE hive.name_ru END,
            'framesPerHive', hive.frames_per_hive),
        'colonies', colonies,
        'budgetMinor', budget,
        'totalMinor', total,
        'requiredMinor', required_total,
        'fits', required_total <= budget,
        'complete', complete,
        'shortfallMinor', greatest(required_total - budget, 0),
        'maxColonies', max_colonies,
        'lines', lines,
        'skipped', skipped);
END
$$;

-- Product documents carry their place and every variant its pack size.
CREATE OR REPLACE FUNCTION catalog_document(product_key uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
   'id', p.id, 'slug', p.slug, 'status', p.status, 'revision', p.revision,
   'brandId', p.brand_id, 'apiarySlot', p.apiary_slot,
   'categoryIds', COALESCE((SELECT jsonb_agg(category_id ORDER BY category_id) FROM product_categories WHERE product_id=p.id), '[]'),
   'translations', COALESCE((SELECT jsonb_object_agg(locale, jsonb_build_object('name',name,'description',description,'seoTitle',seo_title,'seoDescription',seo_description)) FROM product_translations WHERE product_id=p.id), '{}'),
   'variants', COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'sku',v.sku,'name',v.name,'priceMinor',v.price_minor,'currency',v.currency,'active',v.active,
     'packSize',v.pack_size,
     'sale',variant_sale_document(v.id),
     'attributes',COALESCE((SELECT jsonb_object_agg(attribute_code,value) FROM product_attribute_values WHERE variant_id=v.id),'{}'),
     'hiveSystems',COALESCE((SELECT jsonb_agg(h.code ORDER BY h.position) FROM variant_hive_systems vh JOIN hive_systems h ON h.code=vh.system_code WHERE vh.variant_id=v.id),'[]')) ORDER BY v.sku)
     FROM product_variants v WHERE v.product_id=p.id), '[]'),
   'images', COALESCE((SELECT jsonb_agg(jsonb_build_object('id',media_id,'url','/api/v1/media/'||media_id||'/640.webp','srcSet','/api/v1/media/'||media_id||'/320.webp 320w, /api/v1/media/'||media_id||'/640.webp 640w, /api/v1/media/'||media_id||'/1280.webp 1280w') ORDER BY position) FROM product_images WHERE product_id=p.id), '[]')
 ) FROM products p WHERE p.id=product_key
$$;

-- A draft without apiarySlot or packSize keeps what is stored, so an older admin
-- does not clear them. An unknown place is a foreign key violation and a pack size
-- out of range a check violation; both answer INVALID_REFERENCE.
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
      status=body->>'status', revision=revision+1, updated_at=now(),
      apiary_slot=CASE WHEN body ? 'apiarySlot' THEN body->>'apiarySlot' ELSE apiary_slot END
      WHERE id=target;
  ELSE
    INSERT INTO products(id,slug,brand_id,status,apiary_slot)
      VALUES(product_key,body->>'slug',(body->>'brandId')::uuid,body->>'status',body->>'apiarySlot');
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
    INSERT INTO product_variants(id,product_id,sku,name,price_minor,active,pack_size)
      VALUES(variant_key,product_key,item->>'sku',item->>'name',(item->>'priceMinor')::bigint,(item->>'active')::boolean,
        COALESCE((item->>'packSize')::smallint,1))
      ON CONFLICT(id) DO UPDATE SET sku=excluded.sku,name=excluded.name,price_minor=excluded.price_minor,active=excluded.active,
        pack_size=CASE WHEN item ? 'packSize' THEN excluded.pack_size ELSE product_variants.pack_size END;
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
    OR numeric_value_out_of_range THEN RETURN jsonb_build_object('failure','INVALID_REFERENCE');
END
$$;
