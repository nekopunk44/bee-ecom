#include "Loyalty.hpp"
#include "platform/Endpoint.hpp"
#include "platform/Errors.hpp"
#include "platform/Json.hpp"
#include <algorithm>
#include <regex>

namespace bee::loyalty {
namespace {
bool uuid(const std::string& value) {
    static const std::regex pattern("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");
    return std::regex_match(value, pattern);
}

void name(const Json::Value& body, const char* field) {
    if (!body[field].isString()) throw Error(422, "VALIDATION_FAILED", std::string("Invalid field: ") + field);
    const auto raw = body[field].asString();
    const auto count = static_cast<size_t>(std::count_if(raw.begin(), raw.end(),
        [](unsigned char c) { return (c & 0xc0) != 0x80; }));
    if (count < 1 || count > 60 || raw.find_first_not_of(" \t\r\n") == std::string::npos)
        throw Error(422, "VALIDATION_FAILED", std::string("Invalid field: ") + field);
}

Json::Value result(const drogon::orm::Result& rows) {
    auto document = decode(rows[0]["document"].as<std::string>());
    if (!document.isMember("failure")) return document;
    const auto failure = document["failure"].asString();
    if (failure == "NOT_FOUND") throw Error(404, "NOT_FOUND", "Level not found");
    if (failure == "IN_USE")
        throw Error(409, "PROMO_IN_USE", "Orders used this code, so it stays; stop it instead");
    if (failure == "NOT_ENOUGH_POINTS")
        throw Error(409, "NOT_ENOUGH_POINTS", "The customer has fewer points than that");
    if (failure == "BASE_LEVEL")
        throw Error(409, "BASE_LEVEL", "The first level starts at zero and cannot be removed");
    throw Error(409, "LEVEL_CONFLICT", "Another level already starts at this amount");
}
}

Json::Value Service::overview() const {
    return result(db_->execSqlSync("SELECT admin_loyalty_document()::text AS document"));
}

Json::Value Service::saveLevel(const std::string& key, const Json::Value& body,
                               const std::string& actor, const std::string& correlation) const {
    if (!key.empty() && !uuid(key)) throw Error(404, "NOT_FOUND", "Level not found");
    if (!body.isObject()) throw Error(422, "VALIDATION_FAILED", "A JSON object is required");
    name(body, "nameRu");
    name(body, "nameRo");
    if (!body["thresholdMinor"].isIntegral() || body["thresholdMinor"].asInt64() < 0 ||
        body["thresholdMinor"].asInt64() > 100000000000LL)
        throw Error(422, "VALIDATION_FAILED", "Invalid threshold");
    if (!body["discountPercent"].isInt() || body["discountPercent"].asInt() < 0 ||
        body["discountPercent"].asInt() > 50)
        throw Error(422, "VALIDATION_FAILED", "The discount is from 0 to 50 percent");
    Json::Value clean(Json::objectValue);
    for (const auto* field : {"nameRu", "nameRo", "thresholdMinor", "discountPercent"})
        clean[field] = body[field];
    return result(db_->execSqlSync(
        "SELECT admin_loyalty_level_save(NULLIF($1,'')::uuid,$2::jsonb,$3::uuid,$4::uuid)::text AS document",
        key, encode(clean), actor, correlation));
}

Json::Value Service::deleteLevel(const std::string& key, const std::string& actor,
                                 const std::string& correlation) const {
    if (!uuid(key)) throw Error(404, "NOT_FOUND", "Level not found");
    return result(db_->execSqlSync(
        "SELECT admin_loyalty_level_delete($1::uuid,$2::uuid,$3::uuid)::text AS document",
        key, actor, correlation));
}

Json::Value Service::savePeriod(const Json::Value& body, const std::string& actor,
                                const std::string& correlation) const {
    if (!body.isObject() || !body["period"].isString() ||
        (body["period"].asString() != "all" && body["period"].asString() != "year"))
        throw Error(422, "VALIDATION_FAILED", "The period is «all» or «year»");
    return result(db_->execSqlSync(
        "SELECT admin_loyalty_period_save($1,$2::uuid,$3::uuid)::text AS document",
        body["period"].asString(), actor, correlation));
}

Json::Value Service::bonus() const {
    return result(db_->execSqlSync("SELECT admin_bonus_document()::text AS document"));
}

Json::Value Service::saveBonus(const Json::Value& body, const std::string& actor,
                               const std::string& correlation) const {
    const auto number = [&](const char* field, int max) {
        if (!body[field].isInt() || body[field].asInt() < 0 || body[field].asInt() > max)
            throw Error(422, "VALIDATION_FAILED", std::string("Invalid field: ") + field);
        return body[field].asInt();
    };
    if (!body.isObject() || !body["enabled"].isBool() || !body["excludePaid"].isBool())
        throw Error(422, "VALIDATION_FAILED", "Bonus settings are required");
    Json::Value clean(Json::objectValue);
    clean["enabled"] = body["enabled"];
    clean["excludePaid"] = body["excludePaid"];
    clean["earnPercent"] = number("earnPercent", 50);
    clean["payPercent"] = number("payPercent", 100);
    clean["signupPoints"] = number("signupPoints", 100000);
    clean["expireMonths"] = number("expireMonths", 120);
    return result(db_->execSqlSync(
        "SELECT admin_bonus_save($1::jsonb,$2::uuid,$3::uuid)::text AS document",
        encode(clean), actor, correlation));
}

Json::Value Service::customers(const std::string& query) const {
    if (query.size() > 120) throw Error(400, "INVALID_FILTER", "The search text is too long");
    const auto rows = db_->execSqlSync(
        "SELECT admin_bonus_customers($1)::text AS document", query);
    return decode(rows[0]["document"].as<std::string>());
}

Json::Value Service::adjust(const std::string& customer, const Json::Value& body,
                            const std::string& actor, const std::string& correlation) const {
    if (!uuid(customer)) throw Error(404, "NOT_FOUND", "Customer not found");
    if (!body.isObject() || !body["points"].isInt() || body["points"].asInt() == 0 ||
        body["points"].asInt() < -100000 || body["points"].asInt() > 100000)
        throw Error(422, "VALIDATION_FAILED", "Points are a whole number other than zero");
    // The customer sees the reason, so it is required: up to 200 characters.
    if (!body["reason"].isString()) throw Error(422, "VALIDATION_FAILED", "Invalid field: reason");
    const auto reason = body["reason"].asString();
    const auto characters = static_cast<size_t>(std::count_if(reason.begin(), reason.end(),
        [](unsigned char c) { return (c & 0xc0) != 0x80; }));
    if (characters > 200 || reason.find_first_not_of(" \t\r\n") == std::string::npos)
        throw Error(422, "VALIDATION_FAILED", "Invalid field: reason");
    return result(db_->execSqlSync(
        "SELECT admin_bonus_adjust($1::uuid,$2,$3,$4::uuid,$5::uuid)::text AS document",
        customer, body["points"].asInt(), reason, actor, correlation));
}

Json::Value Service::promos() const {
    const auto rows = db_->execSqlSync("SELECT admin_promos_document()::text AS document");
    return decode(rows[0]["document"].as<std::string>());
}

Json::Value Service::savePromo(const std::string& key, const Json::Value& body,
                               const std::string& actor, const std::string& correlation) const {
    static const std::regex code("^[A-Za-z0-9][A-Za-z0-9-]{2,23}$");
    static const std::regex date("^[0-9]{4}-[0-9]{2}-[0-9]{2}$");
    if (!key.empty() && !uuid(key)) throw Error(404, "NOT_FOUND", "Promo code not found");
    if (!body.isObject() || !body["code"].isString() || !std::regex_match(body["code"].asString(), code))
        throw Error(422, "VALIDATION_FAILED", "A code is 3 to 24 Latin letters, digits or hyphens");
    if (!body["kind"].isString() || (body["kind"].asString() != "percent" && body["kind"].asString() != "amount"))
        throw Error(422, "VALIDATION_FAILED", "The discount is a percent or a sum");
    const bool percent = body["kind"].asString() == "percent";
    if (!body["value"].isIntegral() || body["value"].asInt64() < 1 ||
        body["value"].asInt64() > (percent ? 90 : 100000000LL))
        throw Error(422, "VALIDATION_FAILED", "Invalid discount");
    if (!body["minOrderMinor"].isIntegral() || body["minOrderMinor"].asInt64() < 0 ||
        body["minOrderMinor"].asInt64() > 100000000000LL)
        throw Error(422, "VALIDATION_FAILED", "Invalid minimum order");
    if (!body["perCustomer"].isNull() && (!body["perCustomer"].isInt() ||
        body["perCustomer"].asInt() < 1 || body["perCustomer"].asInt() > 1000))
        throw Error(422, "VALIDATION_FAILED", "Invalid uses per customer");
    if (!body["firstOrderOnly"].isBool() || !body["withLevel"].isBool())
        throw Error(422, "VALIDATION_FAILED", "Invalid conditions");
    if (!body["startsOn"].isString() || !std::regex_match(body["startsOn"].asString(), date) ||
        !(body["endsOn"].isNull() || (body["endsOn"].isString() &&
          std::regex_match(body["endsOn"].asString(), date))))
        throw Error(422, "VALIDATION_FAILED", "Dates are YYYY-MM-DD");
    Json::Value clean(Json::objectValue);
    for (const auto* field : {"code", "kind", "value", "minOrderMinor", "perCustomer",
                              "firstOrderOnly", "withLevel", "startsOn", "endsOn"})
        clean[field] = body[field];
    const auto rows = db_->execSqlSync(
        "SELECT admin_promo_save(NULLIF($1,'')::uuid,$2::jsonb,$3::uuid,$4::uuid)::text AS document",
        key, encode(clean), actor, correlation);
    auto document = decode(rows[0]["document"].as<std::string>());
    if (document.isMember("failure") && document["failure"].asString() == "CONFLICT")
        throw Error(409, "PROMO_CONFLICT", "This code already exists or the dates are reversed");
    return result(rows);
}

Json::Value Service::stopPromo(const std::string& key, const std::string& actor,
                               const std::string& correlation) const {
    if (!uuid(key)) throw Error(404, "NOT_FOUND", "Promo code not found");
    return result(db_->execSqlSync(
        "SELECT admin_promo_stop($1::uuid,$2::uuid,$3::uuid)::text AS document", key, actor, correlation));
}

Json::Value Service::deletePromo(const std::string& key, const std::string& actor,
                                 const std::string& correlation) const {
    if (!uuid(key)) throw Error(404, "NOT_FOUND", "Promo code not found");
    return result(db_->execSqlSync(
        "SELECT admin_promo_delete($1::uuid,$2::uuid,$3::uuid)::text AS document", key, actor, correlation));
}

Json::Value Service::sales() const {
    const auto rows = db_->execSqlSync("SELECT admin_sales_document()::text AS document");
    return decode(rows[0]["document"].as<std::string>());
}

Json::Value Service::saveSale(const std::string& key, const Json::Value& body,
                              const std::string& actor, const std::string& correlation) const {
    static const std::regex date("^[0-9]{4}-[0-9]{2}-[0-9]{2}$");
    if (!key.empty() && !uuid(key)) throw Error(404, "NOT_FOUND", "Sale not found");
    if (!body.isObject()) throw Error(422, "VALIDATION_FAILED", "Invalid sale");
    // Names are counted in characters, not bytes: up to 80, as the database allows.
    for (const auto* field : {"nameRu", "nameRo"}) {
        const auto raw = body[field].isString() ? body[field].asString() : std::string();
        const auto count = static_cast<size_t>(std::count_if(raw.begin(), raw.end(),
            [](unsigned char c) { return (c & 0xc0) != 0x80; }));
        if (count < 1 || count > 80 || raw.find_first_not_of(" \t\r\n") == std::string::npos)
            throw Error(422, "VALIDATION_FAILED", "A sale has a name in Russian and in Romanian");
    }
    if (!body["discountPercent"].isInt() || body["discountPercent"].asInt() < 1 ||
        body["discountPercent"].asInt() > 90)
        throw Error(422, "VALIDATION_FAILED", "The discount is 1 to 90 percent");
    const auto scope = body["scope"].isString() ? body["scope"].asString() : "";
    if (scope != "category" && scope != "brand" && scope != "products")
        throw Error(422, "VALIDATION_FAILED", "A sale covers a category, a brand or products");
    if (!body["targets"].isArray() || body["targets"].empty() || body["targets"].size() > 200)
        throw Error(422, "VALIDATION_FAILED", "Choose what the sale covers");
    for (const auto& target : body["targets"]) {
        if (!target.isString() || !uuid(target.asString()))
            throw Error(422, "VALIDATION_FAILED", "Invalid sale target");
    }
    if (!body["startsOn"].isString() || !std::regex_match(body["startsOn"].asString(), date) ||
        !(body["endsOn"].isNull() || (body["endsOn"].isString() &&
          std::regex_match(body["endsOn"].asString(), date))))
        throw Error(422, "VALIDATION_FAILED", "Dates are YYYY-MM-DD");
    if (!body["showOldPrice"].isBool()) throw Error(422, "VALIDATION_FAILED", "Invalid old price flag");
    Json::Value clean(Json::objectValue);
    for (const auto* field : {"nameRu", "nameRo", "discountPercent", "scope", "targets",
                              "startsOn", "endsOn", "showOldPrice"})
        clean[field] = body[field];
    const auto rows = db_->execSqlSync(
        "SELECT admin_sale_save(NULLIF($1,'')::uuid,$2::jsonb,$3::uuid,$4::uuid)::text AS document",
        key, encode(clean), actor, correlation);
    const auto document = decode(rows[0]["document"].as<std::string>());
    if (document.isMember("failure")) {
        const auto failure = document["failure"].asString();
        if (failure == "CONFLICT")
            throw Error(409, "SALE_CONFLICT", "The dates are reversed or something the sale covers is gone");
        if (failure == "NO_TARGETS") throw Error(422, "VALIDATION_FAILED", "Choose what the sale covers");
    }
    return result(rows);
}

Json::Value Service::stopSale(const std::string& key, const std::string& actor,
                              const std::string& correlation) const {
    if (!uuid(key)) throw Error(404, "NOT_FOUND", "Sale not found");
    return result(db_->execSqlSync(
        "SELECT admin_sale_stop($1::uuid,$2::uuid,$3::uuid)::text AS document", key, actor, correlation));
}

Json::Value Service::deleteSale(const std::string& key, const std::string& actor,
                                const std::string& correlation) const {
    if (!uuid(key)) throw Error(404, "NOT_FOUND", "Sale not found");
    const auto rows = db_->execSqlSync(
        "SELECT admin_sale_delete($1::uuid,$2::uuid,$3::uuid)::text AS document", key, actor, correlation);
    const auto document = decode(rows[0]["document"].as<std::string>());
    if (document.isMember("failure") && document["failure"].asString() == "IN_USE")
        throw Error(409, "SALE_IN_USE", "Orders were placed at this sale, so it stays; end it instead");
    return result(rows);
}

Json::Value Service::saveSaleRules(const Json::Value& body, const std::string& actor,
                                   const std::string& correlation) const {
    if (!body.isObject() || !body["saleWithLevel"].isString() ||
        (body["saleWithLevel"].asString() != "max" && body["saleWithLevel"].asString() != "both") ||
        !body["promoOnSale"].isBool() || !body["bonusOnSale"].isBool())
        throw Error(422, "VALIDATION_FAILED", "Invalid sale rules");
    Json::Value clean(Json::objectValue);
    for (const auto* field : {"saleWithLevel", "promoOnSale", "bonusOnSale"}) clean[field] = body[field];
    return result(db_->execSqlSync(
        "SELECT admin_sale_rules_save($1::jsonb,$2::uuid,$3::uuid)::text AS document",
        encode(clean), actor, correlation));
}

void registerRoutes(std::shared_ptr<Service> service,
                    std::shared_ptr<auth::Service> auth, Executor& executor) {
    drogon::app().registerHandler("/api/v1/admin/loyalty",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->require(req, "loyalty.manage");
                return drogon::HttpResponse::newHttpJsonResponse(service->overview());
            });
        }, {drogon::Get});
    drogon::app().registerHandler("/api/v1/admin/loyalty/period",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "loyalty.manage");
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->savePeriod(jsonBody(req), actor.id, requestId(req)));
            });
        }, {drogon::Put});
    drogon::app().registerHandler("/api/v1/admin/loyalty/bonus",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                if (req->method() == drogon::Get) {
                    auth->require(req, "loyalty.manage");
                    return drogon::HttpResponse::newHttpJsonResponse(service->bonus());
                }
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "loyalty.manage");
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->saveBonus(jsonBody(req), actor.id, requestId(req)));
            });
        }, {drogon::Get, drogon::Put});
    drogon::app().registerHandler("/api/v1/admin/loyalty/customers",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->require(req, "loyalty.manage");
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->customers(req->getParameter("q")));
            });
        }, {drogon::Get});
    drogon::app().registerHandler("/api/v1/admin/loyalty/customers/{1}/points",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb,
                                   const std::string& customer) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "loyalty.manage");
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->adjust(customer, jsonBody(req), actor.id, requestId(req)));
            });
        }, {drogon::Post});
    drogon::app().registerHandler("/api/v1/admin/loyalty/promos",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                if (req->method() == drogon::Get) {
                    auth->require(req, "loyalty.manage");
                    return drogon::HttpResponse::newHttpJsonResponse(service->promos());
                }
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "loyalty.manage");
                auto response = drogon::HttpResponse::newHttpJsonResponse(
                    service->savePromo("", jsonBody(req), actor.id, requestId(req)));
                response->setStatusCode(drogon::k201Created);
                return response;
            });
        }, {drogon::Get, drogon::Post});
    drogon::app().registerHandler("/api/v1/admin/loyalty/promos/{1}",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb,
                                   const std::string& key) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "loyalty.manage");
                return drogon::HttpResponse::newHttpJsonResponse(req->method() == drogon::Delete
                    ? service->deletePromo(key, actor.id, requestId(req))
                    : service->savePromo(key, jsonBody(req), actor.id, requestId(req)));
            });
        }, {drogon::Put, drogon::Delete});
    drogon::app().registerHandler("/api/v1/admin/loyalty/promos/{1}/stop",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb,
                                   const std::string& key) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "loyalty.manage");
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->stopPromo(key, actor.id, requestId(req)));
            });
        }, {drogon::Post});
    drogon::app().registerHandler("/api/v1/admin/loyalty/sales",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                if (req->method() == drogon::Get) {
                    auth->require(req, "loyalty.manage");
                    return drogon::HttpResponse::newHttpJsonResponse(service->sales());
                }
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "loyalty.manage");
                auto response = drogon::HttpResponse::newHttpJsonResponse(
                    service->saveSale("", jsonBody(req), actor.id, requestId(req)));
                response->setStatusCode(drogon::k201Created);
                return response;
            });
        }, {drogon::Get, drogon::Post});
    drogon::app().registerHandler("/api/v1/admin/loyalty/sales/{1}",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb,
                                   const std::string& key) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "loyalty.manage");
                return drogon::HttpResponse::newHttpJsonResponse(req->method() == drogon::Delete
                    ? service->deleteSale(key, actor.id, requestId(req))
                    : service->saveSale(key, jsonBody(req), actor.id, requestId(req)));
            });
        }, {drogon::Put, drogon::Delete});
    drogon::app().registerHandler("/api/v1/admin/loyalty/sales/{1}/stop",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb,
                                   const std::string& key) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "loyalty.manage");
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->stopSale(key, actor.id, requestId(req)));
            });
        }, {drogon::Post});
    drogon::app().registerHandler("/api/v1/admin/loyalty/sale-rules",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "loyalty.manage");
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->saveSaleRules(jsonBody(req), actor.id, requestId(req)));
            });
        }, {drogon::Put});
    drogon::app().registerHandler("/api/v1/admin/loyalty/levels",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "loyalty.manage");
                auto response = drogon::HttpResponse::newHttpJsonResponse(
                    service->saveLevel("", jsonBody(req), actor.id, requestId(req)));
                response->setStatusCode(drogon::k201Created);
                return response;
            });
        }, {drogon::Post});
    drogon::app().registerHandler("/api/v1/admin/loyalty/levels/{1}",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb,
                                   const std::string& key) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "loyalty.manage");
                return drogon::HttpResponse::newHttpJsonResponse(req->method() == drogon::Delete
                    ? service->deleteLevel(key, actor.id, requestId(req))
                    : service->saveLevel(key, jsonBody(req), actor.id, requestId(req)));
            });
        }, {drogon::Put, drogon::Delete});
}
}
