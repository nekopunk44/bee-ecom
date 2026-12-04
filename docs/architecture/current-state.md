# Current implementation status — 2026-11-22

The repository contains the foundation, catalog, and commerce increments for
inventory, cart, and orders. The public storefront and admin catalog are usable;
the admin also supports warehouse setup and audited, idempotent stock
adjustments. The storefront supports customer registration, login and logout
with server-side sessions, a persistent cart, checkout with payment on delivery
or online, the order history and cancellation of a new order.

The inventory increment is migration `0004_inventory.sql`. It adds warehouse
balances, an append-only movement history, inventory permissions, the atomic
`inventory_adjust` SQL use case, and an availability projection. REST routes and
an admin workspace manage warehouses and stock. The migration also has database
primitives for multi-warehouse reservations, replay-safe release and bounded
expiry batches. The worker processes expiry batches. The design is recorded in
[ADR 0011](../adr/0011-inventory-ledger.md).

Customer registration creates only the `CUSTOMER` role and its revocable
session atomically. Registration and authentication accept configured trusted
storefront/admin origins; privileged writes remain admin-origin guarded.

The cart is implemented end to end: migration `0005_customer_cart.sql`, the
authenticated `/api/v1/cart`, `/api/v1/cart/items` and
`/api/v1/cart/items/{variantId}` endpoints, and the storefront cart page
(`apps/storefront/src/pages/[locale]/cart.astro`).

Orders come from migration `0006_orders.sql`: `checkout_document` prepares the
checkout, `order_place` places an order (courier, pickup and post delivery, an
idempotency key, stock reserved in the same transaction as the order, the cart
emptied), the customer's order history and cancellation that releases stock,
exposed through `/api/v1/checkout`, `/api/v1/orders`, `/api/v1/orders/{orderId}`
and `/api/v1/orders/{orderId}/cancel`.

The storefront uses them on `/[locale]/checkout/` (courier, pickup from a
warehouse that holds the whole cart, or post; one idempotency key per attempt),
`/[locale]/orders/` and `/[locale]/orders/<id>/` with cancellation. Browser
tests cover these pages against a mocked API; the CI stack check places, replays
and cancels a real order against the API and PostgreSQL. A second stack check,
`infra/scripts/check-concurrency.mjs`, sends competing requests at once: eight
buyers for the last three units, a double submit, parallel retries with one
idempotency key, a customer cancelling while a manager confirms, and two managers
confirming together. It asserts that stock is never oversold or partly reserved
and that reserved stock always equals what open orders hold.

Staff order management is added by migration `0007_order_management.sql`. The
admin «Заказы» tab uses three endpoints: `GET /api/v1/admin/orders` (list with
filtering), `GET /api/v1/admin/orders/{id}` (detail), and
`POST /api/v1/admin/orders/{id}/status` (transition). The lifecycle, concurrency
control, stock fulfilment on ship/pickup, delivery price and tracking number,
permissions and audit are described in [ADR 0012](../adr/0012-order-lifecycle.md).

The storefront home page tells one scroll-driven 3D story over a sticky scene:
an assembled Dadant hive, the hive taken apart with its parts labelled, a body frame
coming forward against the light while the comb fills with honey, and a close-up
of the comb that reacts to the pointer behind the search form
(`apps/storefront/src/lib/hive-story`). The models are built in code with
three.js, which loads as a separate file only when the browser is idle. Without
JavaScript, with reduced motion, with data saving or without WebGL the page shows
the still hero picture and the same text as ordinary sections.

Online payment is added by migration `0016_payments.sql`: the customer chooses
it at checkout and pays on the shop's test bank page; a refused payment can be
repeated, an order unpaid in time is cancelled by the worker, a paid order that
is cancelled is refunded, and staff confirm an online order only after it is
paid. The flow and the provider seam are described in
[ADR 0013](../adr/0013-online-payment.md).

Hive compatibility is added by migration `0017_hive_systems.sql`: variants name
the hive systems they are made for (Dadant, Langstroth–Root, horizontal), the
catalog filters by system and keeps products made for no particular system, the
product page explains which systems fit and why, and the admin editor sets the
systems per variant. See [ADR 0014](../adr/0014-hive-compatibility.md).

The apiary configurator is added by migration `0018_apiary_kit.sql`: for a
budget, a hive system and a number of colonies it fills the places of a
beginner's apiary with the cheapest products in stock that fit, required places
first, and explains every line and every place left out. The storefront page
`/{locale}/configurator/` adds the whole kit to the cart; the admin editor sets
the place of a product and the pack size of its variants. See
[ADR 0015](../adr/0015-apiary-configurator.md).

What does not exist yet: a real acquiring bank behind the payment and
delivery-service adapters.

The local Windows environment has Node.js and can run frontend and PGlite SQL
checks. Docker, CMake and a C++ compiler are not installed, and the user
declined Linux/WSL/Docker installation. Native API builds and real PostgreSQL
concurrency/container checks must therefore run in CI or another equipped
host. A successful SQL migration test is not a substitute for those checks.

Next work: delivery adapters and a real payment provider once the shop has
a contract. Do not present those flows as implemented until their API, frontend
and integration acceptance checks pass.
