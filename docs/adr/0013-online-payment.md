# ADR 0013: Online payment

Status: Accepted

## Context

Customers asked to pay by card when they order instead of paying the courier,
the warehouse or the post office. The shop has no acquiring contract yet, but
the whole flow (waiting for the money, a refused card, an order nobody pays,
a refund after cancelling) must work and be tested before a bank is chosen.
The order lifecycle of [ADR 0012](0012-order-lifecycle.md) and the stock
reservation of [ADR 0011](0011-inventory-ledger.md) must not change.

## Decision

Online payment is implemented in migration `0016_payments.sql`, the
`orders::Service` handlers and the worker.

**One payment per order**

An order is paid either `on_delivery` (no payment row, as before) or `online`.
`order_place_paid` wraps `order_place`: it places the order with the same
reservation and idempotency key and, for online payment, opens one `payments`
row. A replay with the same key returns the same order and the same payment and
keeps the `replayed` flag, so the API still answers 200 instead of 201.

The amount is what the order costs after every discount. When the delivery
price is already known (the courier price from the shop settings, or a free
pickup) it is inside the amount and `covers_delivery` is true; otherwise the
customer pays for delivery on receipt.

**Statuses**

```
pending → paid → refunded (the order is cancelled)
pending → failed → pending (the customer tries again)
pending, failed → expired (time ran out, or the order is cancelled)
```

The payment waits `shop_settings.payment_minutes` (30 by default). The worker
calls `payments_expire` on every poll, next to the reservation expiry: an order
still unpaid when its time runs out is cancelled, its stock goes back and an
`order.cancelled` event with the reason `not_paid` is written. A trigger on the
order status closes the payment when an order is cancelled by the customer or
by staff: a paid payment becomes `refunded`, a waiting one `expired`.

**Staff confirm only paid orders**

Staff transitions go through `order_transition_paid`, which refuses to confirm
an online order whose payment is not `paid` (`PAYMENT_NOT_PAID`, HTTP 409) and
otherwise calls `order_transition` unchanged. Cancelling an unpaid order stays
possible. The admin shows the payment in the queue and in the order, disables
the confirm button until the money arrives and tells what the customer still
pays on receipt (everything, nothing or only the delivery).

**Provider**

`shop_settings.payment_provider` names the bank. The only provider now is
`test`: a page of the shop (`/{locale}/orders/{id}/pay/`) where the customer
pays or refuses, backed by `POST /api/v1/orders/{id}/payment/test`. It is
marked as a test on the page and is refused for any other provider
(`PAYMENT_PROVIDER`). `shop_settings.online_payment` turns online payment off;
checkout then offers only payment on delivery and the API answers
`PAYMENT_UNAVAILABLE`.

## Consequences

- The storefront, admin, worker and tests already go through every payment
  outcome; connecting a bank means a new provider value, its redirect and a
  signed callback that moves the payment to `paid` or `failed`, without
  changing orders or stock.
- An unpaid online order holds its reservation only for the payment time,
  so stock is not locked by customers who leave the bank page.
- The test provider refunds at once. A real one confirms the refund later,
  which needs a `refunding` status before `refunded`.
- `order.paid` and `order.refunded` outbox events are ready for receipts
  and notifications.
