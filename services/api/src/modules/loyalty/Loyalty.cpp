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
