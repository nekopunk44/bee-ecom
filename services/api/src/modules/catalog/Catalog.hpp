#pragma once
#include <drogon/drogon.h>
#include "modules/auth/Auth.hpp"
#include "platform/Executor.hpp"

namespace bee::catalog {
struct Filter {
    // status narrows the administration list only; the public list always shows active products.
    // hive keeps the products that fit this hive system (ADR 0014); empty means any.
    std::string locale="ru", query, category, brand, sort="newest", status, hive;
    int page=1, limit=12;
    long long minPrice=0, maxPrice=100000000;
};
// The apiary configurator (ADR 0015): budget in bani, owned places as codes.
struct KitRequest {
    std::string locale="ru", hive, owned;
    long long budget=0;
    int colonies=1;
};
bool uuid(const std::string& value);
void validateDraft(const Json::Value& draft);
Filter parseFilter(const drogon::HttpRequestPtr& request);
KitRequest parseKit(const std::string& budget, const std::string& hive, const std::string& colonies, const std::string& owned, const std::string& locale);
class Repository {
public:
    explicit Repository(drogon::orm::DbClientPtr db) : db_(std::move(db)) {}
    Json::Value list(const Filter& filter, bool admin) const;
    Json::Value find(const std::string& key, bool admin) const;
    Json::Value metadata(const std::string& locale) const;
    Json::Value save(const Json::Value& draft, const std::string& actor, const std::string& correlation, const std::string& id, int revision) const;
    Json::Value addReference(const std::string& kind, const Json::Value& body, const std::string& actor, const std::string& correlation) const;
    Json::Value references() const;
    Json::Value updateReference(const std::string& kind, const std::string& key, const Json::Value& body, const std::string& actor, const std::string& correlation) const;
    Json::Value deleteReference(const std::string& kind, const std::string& key, const std::string& actor, const std::string& correlation) const;
    Json::Value apiaryKit(const KitRequest& request) const;
private:
    drogon::orm::DbClientPtr db_;
};
class Service {
public:
    explicit Service(std::shared_ptr<Repository> repository) : repository_(std::move(repository)) {}
    Json::Value list(const Filter& filter, bool admin) const;
    Json::Value find(const std::string& key, bool admin) const;
    Json::Value metadata(const std::string& locale) const { return repository_->metadata(locale); }
    Json::Value save(const Json::Value& draft, const std::string& actor, const std::string& correlation, const std::string& id, int revision) const;
    Json::Value addReference(const std::string& kind, const Json::Value& body, const std::string& actor, const std::string& correlation) const;
    Json::Value references() const { return repository_->references(); }
    Json::Value updateReference(const std::string& kind, const std::string& key, const Json::Value& body, const std::string& actor, const std::string& correlation) const;
    Json::Value deleteReference(const std::string& kind, const std::string& key, const std::string& actor, const std::string& correlation) const;
    Json::Value apiaryKit(const KitRequest& request) const;
private:
    std::shared_ptr<Repository> repository_;
};
void registerRoutes(std::shared_ptr<Service> service, std::shared_ptr<auth::Service> auth, Executor& executor);
}
