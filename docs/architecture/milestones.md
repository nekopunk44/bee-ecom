# Delivery milestones

1. **Foundation (implemented; container verification pending):** independent applications, validated configuration,
   Compose infrastructure, health/readiness, PostgreSQL/Redis connectivity,
   correlated JSON logs, initial OpenAPI/client generation, migration runner,
   outbox worker skeleton, CI, operational docs and smoke checks.
   Acceptance: frontend checks/builds pass; on a Docker host all services become
   healthy, readiness exercises dependencies, routes resolve by hostname, and
   dependency outage/recovery behaves as documented.
2. **Catalog (current):** translated categories/brands/products/variants/attributes,
   S3 media processing, public catalog and product pages, search/filtering,
   server-authorized admin CRUD and SEO. Deliver end-to-end, not isolated APIs.
   See [implemented catalog and remaining scope](catalog.md).
3. **Commerce (in progress):** multi-warehouse balances, append-only movements,
   audited/idempotent adjustments, warehouse management UI/API, availability,
   and database reservation/release/expiry primitives with a worker are
   implemented, as are customer accounts and the cart (API and storefront UI).
   Checkout, order history and cancellation (API and storefront UI) are implemented; staff order management (admin «Заказы» tab with list, detail and status transitions) is implemented; online payment works end to end through a test provider (ADR 0013); a real acquirer and delivery adapters remain. Acceptance requires concurrent buyers
   against real PostgreSQL and idempotent end-to-end checkout; both run in the CI
   stack checks (`check-catalog.mjs`, `check-concurrency.mjs`).
4. **Distinctive features (in progress):** compatibility with hive systems
   (ADR 0014) and the budget-aware apiary configurator (ADR 0015) are
   implemented, and favorites exist in the storefront; explainable
   recommendations, comparison and warehouse views remain.
5. **Hardening:** rate limits, 2FA, audit coverage, Prometheus/Grafana, real-user
   performance budgets, E2E commerce tests, recovery drill, staging/CD workflow
   and deployment approval. No production launch before this acceptance gate.

Do not present an unimplemented milestone as working UI. Each step extends the
contract, database migration, backend use case, usable UI and relevant tests.
