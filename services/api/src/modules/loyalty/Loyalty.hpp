#pragma once
#include <drogon/drogon.h>
#include "modules/auth/Auth.hpp"
#include "platform/Executor.hpp"

namespace bee::loyalty {
// Loyalty levels: settings for staff. The discount itself is applied by the database
// when an order is placed, so checkout and orders need nothing from this module.
class Service {
public:
    explicit Service(drogon::orm::DbClientPtr db) : db_(std::move(db)) {}
    Json::Value overview() const;
    Json::Value saveLevel(const std::string& key, const Json::Value& body,
                          const std::string& actor, const std::string& correlation) const;
    Json::Value deleteLevel(const std::string& key, const std::string& actor,
                            const std::string& correlation) const;
    Json::Value savePeriod(const Json::Value& body, const std::string& actor,
                           const std::string& correlation) const;
    Json::Value bonus() const;
    Json::Value saveBonus(const Json::Value& body, const std::string& actor,
                          const std::string& correlation) const;
    Json::Value customers(const std::string& query) const;
    Json::Value adjust(const std::string& customer, const Json::Value& body,
                       const std::string& actor, const std::string& correlation) const;
    Json::Value promos() const;
    Json::Value savePromo(const std::string& key, const Json::Value& body,
                          const std::string& actor, const std::string& correlation) const;
    Json::Value stopPromo(const std::string& key, const std::string& actor,
                          const std::string& correlation) const;
    Json::Value deletePromo(const std::string& key, const std::string& actor,
                            const std::string& correlation) const;
    Json::Value sales() const;
    Json::Value saveSale(const std::string& key, const Json::Value& body,
                         const std::string& actor, const std::string& correlation) const;
    Json::Value stopSale(const std::string& key, const std::string& actor,
                         const std::string& correlation) const;
    Json::Value deleteSale(const std::string& key, const std::string& actor,
                           const std::string& correlation) const;
    Json::Value saveSaleRules(const Json::Value& body, const std::string& actor,
                              const std::string& correlation) const;
private:
    drogon::orm::DbClientPtr db_;
};
void registerRoutes(std::shared_ptr<Service> service,
                    std::shared_ptr<auth::Service> auth, Executor& executor);
}
