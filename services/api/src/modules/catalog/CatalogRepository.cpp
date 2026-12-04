#include "Catalog.hpp"
#include "platform/Json.hpp"
#include "platform/Errors.hpp"

namespace bee::catalog {
Json::Value Repository::list(const Filter& f,bool admin) const {
    // Drogon sends int parameters as 4-byte binary without a type; untyped LIMIT/OFFSET
    // would be inferred as bigint and rejected, hence the explicit integer casts.
    // The public list also carries facets. Each one ignores its own filter (category counts
    // ignore the chosen category, the price histogram ignores the price range), so the
    // shopper sees what another choice would give. The histogram has 24 buckets on a
    // logarithmic scale between the cheapest and the dearest product.
    // The hive system ($13) narrows the base set like the search does, so every facet respects it.
    // The administration list instead filters by status and adds each product's stock,
    // in total and per warehouse, so the list shows what is left without another request.
    const auto rows=db_->execSqlSync(R"SQL(
      WITH variants AS (
        SELECT p.id,p.created_at,p.brand_id,t.name,v.price_minor,
          ($4='' OR EXISTS(SELECT 1 FROM product_categories pc WHERE pc.product_id=p.id AND pc.category_id=NULLIF($4,'')::uuid)) AS in_category,
          ($5='' OR p.brand_id=NULLIF($5,'')::uuid) AS in_brand,
          v.price_minor BETWEEN $6::bigint AND $7::bigint AS in_price
        FROM products p JOIN product_translations t ON t.product_id=p.id AND t.locale=$1
        JOIN product_variants v ON v.product_id=p.id AND ($2::boolean OR v.active)
        WHERE ($2::boolean OR p.status='active') AND (NOT $2::boolean OR $12='' OR p.status=$12) AND product_fits_hive(p.id,$13)
          AND ($3='' OR to_tsvector('simple',t.name||' '||t.description) @@ plainto_tsquery('simple',$3) OR t.name ILIKE '%'||replace(replace(replace($3,'\','\\'),'%','\%'),'_','\_')||'%')
      ), filtered AS (
        SELECT id,created_at,name,min(price_minor) AS price FROM variants
        WHERE in_category AND in_brand AND in_price GROUP BY id,created_at,name
      ), page AS (
        SELECT * FROM filtered ORDER BY
          CASE WHEN $8='price_asc' THEN price END ASC,
          CASE WHEN $8='price_desc' THEN price END DESC,
          CASE WHEN $8='name' THEN name END ASC,
          created_at DESC,id LIMIT $9::integer OFFSET $10::integer
      ), prices AS (
        SELECT id,min(price_minor) AS price FROM variants WHERE in_category AND in_brand GROUP BY id
      )
      SELECT (jsonb_build_object('items',COALESCE((SELECT jsonb_agg(CASE WHEN $2::boolean
          THEN catalog_document(page.id)||jsonb_build_object('stock',(
            SELECT jsonb_build_object('onHand',COALESCE(sum(per.on_hand),0),'reserved',COALESCE(sum(per.reserved),0),
              'warehouses',COALESCE(jsonb_agg(jsonb_build_object('code',per.code,'name',per.name,'onHand',per.on_hand,'reserved',per.reserved) ORDER BY per.code),'[]'))
            FROM (SELECT w.code,w.name,sum(b.on_hand)::integer AS on_hand,sum(b.reserved)::integer AS reserved
              FROM inventory_balances b JOIN product_variants pv ON pv.id=b.variant_id JOIN warehouses w ON w.id=b.warehouse_id
              WHERE pv.product_id=page.id GROUP BY w.code,w.name) per))
          ELSE catalog_document(page.id) END) FROM page),'[]'),
        'total',(SELECT count(*) FROM filtered),'page',$11::integer,'limit',$9::integer)
        || CASE WHEN $2::boolean THEN '{}'::jsonb ELSE jsonb_build_object('facets',jsonb_build_object(
          'categories',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',category_id,'count',products) ORDER BY category_id) FROM (
            SELECT pc.category_id,count(DISTINCT v.id) AS products FROM variants v
            JOIN product_categories pc ON pc.product_id=v.id WHERE v.in_brand AND v.in_price GROUP BY pc.category_id) counted),'[]'),
          'brands',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',brand_id,'count',products) ORDER BY brand_id) FROM (
            SELECT brand_id,count(DISTINCT id) AS products FROM variants
            WHERE brand_id IS NOT NULL AND in_category AND in_price GROUP BY brand_id) counted),'[]'),
          'price',(SELECT jsonb_build_object('min',low,'max',high,'histogram',(
            SELECT jsonb_agg(COALESCE(counted.products,0) ORDER BY bucket) FROM generate_series(1,24) bucket
            LEFT JOIN (SELECT width_bucket(ln(greatest(price,1)::float8),ln(greatest(low,1)::float8),ln(greatest(high,1)::float8)+1e-9,24) AS slot,count(*) AS products
              FROM prices GROUP BY 1) counted ON counted.slot=bucket))
            FROM (SELECT min(price) AS low,max(price) AS high FROM prices) bounds WHERE high IS NOT NULL)
        )) END)::text AS document
    )SQL", f.locale,admin,f.query,f.category,f.brand,f.minPrice,f.maxPrice,f.sort,f.limit,(f.page-1)*f.limit,f.page,f.status,f.hive);
    return decode(rows[0]["document"].as<std::string>());
}
Json::Value Repository::find(const std::string& key,bool admin) const {
    const auto rows=admin ? db_->execSqlSync("SELECT catalog_document(id)::text AS document FROM products WHERE id=$1::uuid",key)
        : db_->execSqlSync("SELECT catalog_document(id)::text AS document FROM products WHERE slug=$1 AND status='active' AND EXISTS(SELECT 1 FROM product_variants WHERE product_id=products.id AND active)",key);
    return rows.empty()?Json::Value():decode(rows[0]["document"].as<std::string>());
}
Json::Value Repository::metadata(const std::string& locale) const {
    const auto rows=db_->execSqlSync(R"SQL(
      SELECT jsonb_build_object(
        'categories',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'slug',c.slug,'name',t.name) ORDER BY t.name) FROM categories c JOIN category_translations t ON t.category_id=c.id AND t.locale=$1),'[]'),
        'brands',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'slug',slug,'name',name) ORDER BY name) FROM brands),'[]'),
        'attributes',COALESCE((SELECT jsonb_agg(jsonb_build_object('code',code,'name',CASE WHEN $1='ro' THEN name_ro ELSE name_ru END,'unit',unit) ORDER BY code) FROM product_attributes),'[]'),
        'hiveSystems',COALESCE((SELECT jsonb_agg(jsonb_build_object('code',code,'name',CASE WHEN $1='ro' THEN name_ro ELSE name_ru END,
          'frameWidthMm',frame_width_mm,'frameHeightMm',frame_height_mm,'superFrameHeightMm',super_frame_height_mm,
          'framesPerHive',frames_per_hive) ORDER BY position) FROM hive_systems),'[]'),
        'apiarySlots',COALESCE((SELECT jsonb_agg(jsonb_build_object('code',code,'name',CASE WHEN $1='ro' THEN name_ro ELSE name_ru END,
          'note',CASE WHEN $1='ro' THEN note_ro ELSE note_ru END,'required',required) ORDER BY position) FROM apiary_slots),'[]')
      )::text AS document
    )SQL",locale);
    return decode(rows[0]["document"].as<std::string>());
}
Json::Value Repository::save(const Json::Value& draft,const std::string& actor,const std::string& correlation,const std::string& id,int revision) const {
    const auto rows=db_->execSqlSync("SELECT catalog_save($1::jsonb,$2::uuid,$3::uuid,NULLIF($4,'')::uuid,$5::integer)::text AS document",encode(draft),actor,correlation,id,revision);
    return decode(rows[0]["document"].as<std::string>());
}
Json::Value Repository::addReference(const std::string& kind,const Json::Value& body,const std::string& actor,const std::string& correlation) const {
    // A single transaction includes both reference and audit record; JSON keys are validated in the service.
    const std::string sql=kind=="brands"?R"SQL(
      WITH inserted AS (INSERT INTO brands(slug,name) VALUES($1::jsonb->>'slug',$1::jsonb->>'name') RETURNING id),
      audit AS (INSERT INTO audit_logs(actor_id,action,entity_id,request_id) SELECT $2::uuid,'brand.created',id,$3::uuid FROM inserted)
      SELECT id::text FROM inserted
    )SQL":kind=="categories"?R"SQL(
      WITH inserted AS (INSERT INTO categories(slug) VALUES($1::jsonb->>'slug') RETURNING id),
      translations AS (INSERT INTO category_translations SELECT id,'ru',$1::jsonb->>'nameRu' FROM inserted UNION ALL SELECT id,'ro',$1::jsonb->>'nameRo' FROM inserted),
      audit AS (INSERT INTO audit_logs(actor_id,action,entity_id,request_id) SELECT $2::uuid,'category.created',id,$3::uuid FROM inserted)
      SELECT id::text FROM inserted
    )SQL":R"SQL(
      WITH inserted AS (INSERT INTO product_attributes(code,name_ru,name_ro,unit) VALUES($1::jsonb->>'code',$1::jsonb->>'nameRu',$1::jsonb->>'nameRo',$1::jsonb->>'unit') RETURNING code),
      audit AS (INSERT INTO audit_logs(actor_id,action,entity_id,request_id,changes) SELECT $2::uuid,'attribute.created',gen_random_uuid(),$3::uuid,jsonb_build_object('code',code) FROM inserted)
      SELECT code AS id FROM inserted
    )SQL";
    try { const auto rows=db_->execSqlSync(sql,encode(body),actor,correlation); Json::Value result; result["id"]=rows[0]["id"].as<std::string>(); return result; }
    catch(const drogon::orm::DrogonDbException&) { throw Error(409,"REFERENCE_CONFLICT","The reference could not be created. Refresh and check for duplicates"); }
}
Json::Value Repository::references() const {
    const auto rows=db_->execSqlSync("SELECT admin_references_document()::text AS document");
    return decode(rows[0]["document"].as<std::string>());
}
namespace {
// Both functions answer with a document or with {failure}; the codes map to HTTP here.
Json::Value referenceResult(const drogon::orm::Result& rows) {
    auto result=decode(rows[0]["document"].as<std::string>());
    if(!result.isMember("failure")) return result;
    const auto failure=result["failure"].asString();
    if(failure=="NOT_FOUND") throw Error(404,"NOT_FOUND","Reference not found");
    if(failure=="IN_USE") throw Error(409,"REFERENCE_IN_USE","Products still use this reference");
    throw Error(409,"REFERENCE_CONFLICT","The address is already used by another reference");
}
}
Json::Value Repository::updateReference(const std::string& kind,const std::string& key,const Json::Value& body,const std::string& actor,const std::string& correlation) const {
    return referenceResult(db_->execSqlSync("SELECT admin_reference_update($1,$2,$3::jsonb,$4::uuid,$5::uuid)::text AS document",kind,key,encode(body),actor,correlation));
}
Json::Value Repository::deleteReference(const std::string& kind,const std::string& key,const std::string& actor,const std::string& correlation) const {
    return referenceResult(db_->execSqlSync("SELECT admin_reference_delete($1,$2,$3::uuid,$4::uuid)::text AS document",kind,key,actor,correlation));
}
Json::Value Repository::apiaryKit(const KitRequest& k) const {
    // Owned places travel as one comma-separated text; the service has checked every code.
    const auto rows=db_->execSqlSync(R"SQL(
      SELECT apiary_kit($1::bigint,$2,$3::integer,string_to_array(NULLIF($4,''),','),$5)::text AS document
    )SQL",k.budget,k.hive,k.colonies,k.owned,k.locale);
    return decode(rows[0]["document"].as<std::string>());
}
}
