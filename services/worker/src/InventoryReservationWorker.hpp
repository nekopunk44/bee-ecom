#pragma once
#include <drogon/orm/DbClient.h>

namespace bee::inventory {
class ReservationWorker {
public:
    explicit ReservationWorker(drogon::orm::DbClientPtr database);
    unsigned long expireBatch() const;
    // Cancels orders that were not paid online in time and returns their stock.
    unsigned long expirePayments() const;
private:
    drogon::orm::DbClientPtr database_;
};
}
