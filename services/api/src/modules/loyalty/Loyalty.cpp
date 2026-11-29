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
