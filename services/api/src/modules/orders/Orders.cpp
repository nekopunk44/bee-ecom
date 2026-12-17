#include "Orders.hpp"
#include "platform/Endpoint.hpp"
#include "platform/Errors.hpp"
#include "platform/Json.hpp"
#include <charconv>
#include <regex>

namespace bee::orders {
namespace {
bool uuid(const std::string& value) {
    static const std::regex pattern(
        "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");
    return std::regex_match(value, pattern);
}

long long integer(const std::string& input, long long fallback, long long min, long long max) {
    if (input.empty()) return fallback;
    long long value;
    const auto [end, error] = std::from_chars(input.data(), input.data() + input.size(), value);
    if (error != std::errc{} || end != input.data() + input.size() || value < min || value > max)
        throw Error(400, "INVALID_FILTER", "Invalid page size or offset");
    return value;
}

void locale(const std::string& value) {
    if (value != "ru" && value != "ro")
        throw Error(400, "INVALID_LOCALE", "Locale must be ru or ro");
}

Json::Value result(const drogon::orm::Result& rows) {
    if (rows.empty() || rows[0]["document"].isNull())
        throw Error(404, "NOT_FOUND", "Order not found");
    auto document = decode(rows[0]["document"].as<std::string>());
    if (document.isNull())
        throw Error(404, "NOT_FOUND", "Order not found");
    if (!document.isObject() || !document.isMember("failure")) return document;
    const auto code = document["failure"].asString();
    if (code == "INVALID_ORDER")
        throw Error(400, code, "Order request is malformed");
    if (code == "INVALID_LOCALE")
        throw Error(400, code, "Locale must be ru or ro");
    if (code == "INVALID_DELIVERY")
        throw Error(422, code, "Choose a delivery method");
    if (code == "INVALID_RECIPIENT")
        throw Error(422, code, "Enter the recipient's name");
    if (code == "INVALID_PHONE")
        throw Error(422, code, "Enter a Moldovan phone number");
    if (code == "INVALID_ADDRESS")
        throw Error(422, code, "Enter the delivery address");
    if (code == "INVALID_LOCALITY")
        throw Error(422, code, "Enter the locality");
    if (code == "INVALID_POSTAL_CODE")
        throw Error(422, code, "The postal code must have four digits");
    if (code == "INVALID_COMMENT")
        throw Error(422, code, "The comment is too long");
    if (code == "INVALID_WAREHOUSE")
        throw Error(422, code, "Choose an available pickup warehouse");
    if (code == "CART_EMPTY")
        throw Error(409, code, "The cart is empty");
    if (code == "ITEM_UNAVAILABLE")
        throw Error(409, code, "A product in the cart is no longer available");
    if (code == "INVENTORY_NOT_AVAILABLE")
        throw Error(409, code, "Not enough stock for a product in the cart");
    if (code == "IDEMPOTENCY_CONFLICT")
        throw Error(409, code, "Idempotency key was already used for another order");
    if (code == "NOT_FOUND")
        throw Error(404, code, "Order not found");
    if (code == "ORDER_NOT_CANCELLABLE")
        throw Error(409, code, "Only a new order can be cancelled");
    if (code == "ORDER_STATUS_CHANGED")
        throw Error(409, code, "The order has changed; refresh it before the next step");
    if (code == "INVALID_TRANSITION")
        throw Error(409, code, "This step is not possible from the current status");
    if (code == "INVALID_DELIVERY_PRICE")
        throw Error(422, code, "The delivery price is set when a courier or post order is confirmed");
    if (code == "INVALID_TRACKING_NUMBER")
        throw Error(422, code, "The tracking number is set when the order ships");
    if (code == "INVALID_PAYMENT")
        throw Error(422, code, "Payment is on delivery or online");
    if (code == "PAYMENT_UNAVAILABLE")
        throw Error(409, code, "The shop does not take online payment now");
    if (code == "PAYMENT_PROVIDER")
        throw Error(409, code, "This payment goes through a real bank, not the test page");
    if (code == "PAYMENT_NOT_PENDING")
        throw Error(409, code, "The payment is not waiting for the customer");
    if (code == "PAYMENT_EXPIRED")
        throw Error(409, code, "The time to pay has run out; the order is cancelled");
    if (code == "PAYMENT_NOT_PAID")
        throw Error(409, code, "An online order is confirmed after it is paid");
    throw Error(500, "ORDER_FAILED", "Order operation could not be completed");
}
}

Json::Value Service::checkout(const std::string& customer, const std::string& language) const {
    locale(language);
    const auto rows = db_->execSqlSync(
        "SELECT checkout_document($1::uuid,$2)::text AS document", customer, language);
    return result(rows);
}

Json::Value Service::place(const std::string& customer, const std::string& idempotencyKey,
                           const Json::Value& body, const std::string& language) const {
    locale(language);
    if (!uuid(idempotencyKey))
        throw Error(400, "IDEMPOTENCY_KEY_REQUIRED", "A UUID Idempotency-Key header is required");
    if (!body.isObject())
        throw Error(400, "INVALID_BODY", "A JSON object is required");
    const auto rows = db_->execSqlSync(
        "SELECT order_place_paid($1::uuid,$2::uuid,$3::jsonb,$4)::text AS document",
        customer, idempotencyKey, encode(body), language);
    return result(rows);
}

// The choice waits on the cart; the database spends the points when the order is placed.
Json::Value Service::useBonus(const std::string& customer, const Json::Value& body,
                              const std::string& language) const {
    if (!body.isObject() || !body["use"].isBool())
        throw Error(422, "VALIDATION_FAILED", "«use» must be true or false");
    db_->execSqlSync("SELECT checkout_use_bonus($1::uuid,$2)", customer, body["use"].asBool());
    return checkout(customer, language);
}

// The code waits on the cart; the order takes it only if it still applies.
Json::Value Service::usePromo(const std::string& customer, const Json::Value& body,
                              const std::string& language) const {
    static const std::regex code("^[A-Za-z0-9][A-Za-z0-9-]{2,23}$");
    if (!body.isObject() || !(body["code"].isNull() || body["code"].isString()))
        throw Error(422, "VALIDATION_FAILED", "«code» is a promo code or null");
    std::string text;
    if (body["code"].isString()) {
        text = body["code"].asString();
        text.erase(0, text.find_first_not_of(" \t"));
        text.erase(text.find_last_not_of(" \t") + 1);
        if (!std::regex_match(text, code)) throw Error(404, "PROMO_NOT_FOUND", "No such promo code");
    }
    const auto rows = db_->execSqlSync(
        "SELECT checkout_use_promo($1::uuid,NULLIF($2,''))::text AS document", customer, text);
    if (decode(rows[0]["document"].as<std::string>()).isMember("failure"))
        throw Error(404, "PROMO_NOT_FOUND", "No such promo code");
    return checkout(customer, language);
}

Json::Value Service::list(const std::string& customer) const {
    const auto rows = db_->execSqlSync(
        "SELECT customer_orders_document($1::uuid)::text AS document", customer);
    return result(rows);
}

Json::Value Service::get(const std::string& customer, const std::string& orderId) const {
    if (!uuid(orderId))
        throw Error(404, "NOT_FOUND", "Order not found");
    const auto rows = db_->execSqlSync(
        "SELECT customer_order_document($1::uuid,$2::uuid)::text AS document", customer, orderId);
    return result(rows);
}

Json::Value Service::cancel(const std::string& customer, const std::string& orderId) const {
    if (!uuid(orderId))
        throw Error(404, "NOT_FOUND", "Order not found");
    const auto rows = db_->execSqlSync(
        "SELECT order_cancel($1::uuid,$2::uuid)::text AS document", customer, orderId);
    return result(rows);
}

// The stand-in bank page: only a payment that goes through the test provider can be decided here.
Json::Value Service::payTest(const std::string& customer, const std::string& orderId,
                             const Json::Value& body) const {
    if (!uuid(orderId))
        throw Error(404, "NOT_FOUND", "Order not found");
    if (!body.isObject() || !body["outcome"].isString() ||
        (body["outcome"].asString() != "paid" && body["outcome"].asString() != "failed"))
        throw Error(422, "VALIDATION_FAILED", "«outcome» is paid or failed");
    const auto rows = db_->execSqlSync(
        "SELECT customer_payment_test($1::uuid,$2::uuid,$3)::text AS document",
        customer, orderId, body["outcome"].asString());
    return result(rows);
}

Json::Value Service::retryPayment(const std::string& customer, const std::string& orderId) const {
    if (!uuid(orderId))
        throw Error(404, "NOT_FOUND", "Order not found");
    const auto rows = db_->execSqlSync(
        "SELECT customer_payment_retry($1::uuid,$2::uuid)::text AS document", customer, orderId);
    return result(rows);
}

Json::Value Service::adminList(const std::string& status, const std::string& query,
                               long long limit, long long offset) const {
    // «active» и «closed» — группы для вкладок очереди заказов.
    static const std::regex statuses(
        "^(new|confirmed|ready|shipped|completed|cancelled|active|closed)?$");
    if (!std::regex_match(status, statuses))
        throw Error(400, "INVALID_FILTER", "Unknown order status");
    if (query.size() > 120)
        throw Error(400, "INVALID_FILTER", "The search text is too long");
    const auto rows = db_->execSqlSync(
        "SELECT admin_orders_document(NULLIF($1,''),NULLIF($2,''),$3::integer,$4::integer)::text AS document",
        status, query, static_cast<int>(limit), static_cast<int>(offset));
    return result(rows);
}

Json::Value Service::adminGet(const std::string& orderId) const {
    if (!uuid(orderId))
        throw Error(404, "NOT_FOUND", "Order not found");
    const auto rows = db_->execSqlSync(
        "SELECT admin_order_document($1::uuid)::text AS document", orderId);
    return result(rows);
}

Json::Value Service::transition(const std::string& actor, const std::string& orderId,
                                const Json::Value& change, const std::string& requestId) const {
    if (!uuid(orderId))
        throw Error(404, "NOT_FOUND", "Order not found");
    if (!change.isObject() || !change["from"].isString() || !change["to"].isString())
        throw Error(422, "VALIDATION_FAILED", "The current and the next status are required");
    const auto rows = db_->execSqlSync(
        "SELECT order_transition_paid($1::uuid,$2::uuid,$3::uuid,$4::jsonb)::text AS document",
        actor, orderId, requestId, encode(change));
    return result(rows);
}

void registerRoutes(std::shared_ptr<Service> service,
                    std::shared_ptr<auth::Service> auth, Executor& executor) {
    drogon::app().registerHandler("/api/v1/checkout",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                const auto principal = auth->require(req);
                const auto language = req->getParameter("locale").empty()
                    ? "ru" : req->getParameter("locale");
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->checkout(principal.id, language));
            });
        }, {drogon::Get});

    drogon::app().registerHandler("/api/v1/checkout/promo",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireAuthOrigin(req);
                const auto principal = auth->require(req);
                const auto language = req->getParameter("locale").empty()
                    ? "ru" : req->getParameter("locale");
                locale(language);
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->usePromo(principal.id, jsonBody(req), language));
            });
        }, {drogon::Put});

    drogon::app().registerHandler("/api/v1/checkout/bonus",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireAuthOrigin(req);
                const auto principal = auth->require(req);
                const auto language = req->getParameter("locale").empty()
                    ? "ru" : req->getParameter("locale");
                locale(language);
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->useBonus(principal.id, jsonBody(req), language));
            });
        }, {drogon::Put});

    drogon::app().registerHandler("/api/v1/orders",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireAuthOrigin(req);
                const auto principal = auth->require(req);
                const auto key = req->getHeader("Idempotency-Key");
                if (!uuid(key))
                    throw Error(400, "IDEMPOTENCY_KEY_REQUIRED", "A UUID Idempotency-Key header is required");
                const auto body = jsonBody(req);
                if (!body.isObject())
                    throw Error(400, "INVALID_BODY", "A JSON object is required");
                const auto language = req->getParameter("locale").empty()
                    ? "ru" : req->getParameter("locale");
                const auto doc = service->place(principal.id, key, body, language);
                auto response = drogon::HttpResponse::newHttpJsonResponse(doc);
                const bool replayed = doc.isMember("replayed") && doc["replayed"].asBool();
                response->setStatusCode(replayed ? drogon::k200OK : drogon::k201Created);
                return response;
            });
        }, {drogon::Post});

    drogon::app().registerHandler("/api/v1/orders",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                const auto principal = auth->require(req);
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->list(principal.id));
            });
        }, {drogon::Get});

    drogon::app().registerHandler("/api/v1/orders/{1}",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb,
                                   const std::string& orderId) {
            dispatch(executor, req, std::move(cb), [=] {
                const auto principal = auth->require(req);
                if (!uuid(orderId))
                    throw Error(404, "NOT_FOUND", "Order not found");
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->get(principal.id, orderId));
            });
        }, {drogon::Get});

    drogon::app().registerHandler("/api/v1/orders/{1}/cancel",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb,
                                   const std::string& orderId) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireAuthOrigin(req);
                const auto principal = auth->require(req);
                if (!uuid(orderId))
                    throw Error(404, "NOT_FOUND", "Order not found");
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->cancel(principal.id, orderId));
            });
        }, {drogon::Post});

    drogon::app().registerHandler("/api/v1/orders/{1}/payment/test",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb,
                                   const std::string& orderId) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireAuthOrigin(req);
                const auto principal = auth->require(req);
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->payTest(principal.id, orderId, jsonBody(req)));
            });
        }, {drogon::Post});

    drogon::app().registerHandler("/api/v1/orders/{1}/payment/retry",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb,
                                   const std::string& orderId) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireAuthOrigin(req);
                const auto principal = auth->require(req);
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->retryPayment(principal.id, orderId));
            });
        }, {drogon::Post});

    drogon::app().registerHandler("/api/v1/admin/orders",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->require(req, "orders.read");
                return drogon::HttpResponse::newHttpJsonResponse(service->adminList(
                    req->getParameter("status"), req->getParameter("q"),
                    integer(req->getParameter("limit"), 25, 1, 100),
                    integer(req->getParameter("offset"), 0, 0, 1000000)));
            });
        }, {drogon::Get});

    drogon::app().registerHandler("/api/v1/admin/orders/{1}",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb,
                                   const std::string& orderId) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->require(req, "orders.read");
                return drogon::HttpResponse::newHttpJsonResponse(service->adminGet(orderId));
            });
        }, {drogon::Get});

    drogon::app().registerHandler("/api/v1/admin/orders/{1}/status",
        [service, auth, &executor](const drogon::HttpRequestPtr& req, Reply&& cb,
                                   const std::string& orderId) {
            dispatch(executor, req, std::move(cb), [=] {
                auth->requireOrigin(req);
                const auto actor = auth->require(req, "orders.manage");
                return drogon::HttpResponse::newHttpJsonResponse(
                    service->transition(actor.id, orderId, jsonBody(req), requestId(req)));
            });
        }, {drogon::Post});
}
}
