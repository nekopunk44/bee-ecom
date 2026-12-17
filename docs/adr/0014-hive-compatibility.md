# ADR 0014: Hive compatibility

Status: Accepted

## Context

Most beekeeping equipment is made for one hive system: a Dadant brood frame
(435×300) does not go into a Langstroth–Root body (frame 435×230), and wax
foundation, frame feeders and honey supers follow the same split. Customers
in Moldova keep Dadant, Langstroth–Root and horizontal hives, and the most
common mistake is to buy a part for another system. Until now the storefront
only offered a text search for the system name, which misses products whose
description does not repeat it.

Milestone 4 asks for compatibility rules that are server-owned, deterministic
and explainable, without an external model in the purchase decision.

## Decision

Compatibility is implemented in migration `0017_hive_systems.sql`, the catalog
module of the API, the storefront catalog and product pages and the admin
product editor.

**Systems are a rule of the shop**

`hive_systems` holds the systems with their names in both languages and frame
sizes: Dadant (brood frame 435×300, super frame 435×145), Langstroth–Root
(435×230, super 435×145) and the horizontal hive (435×300, no supers). Staff do
not edit this list; a new system comes with its own migration, so the rules are
versioned with the schema. `GET /api/v1/catalog/metadata` returns the list.

**Variants, not products, fit a system**

One product often has a variant per system (wax foundation for Dadant and for
Langstroth–Root), so `variant_hive_systems` links variants to systems. A variant
without links fits any hive: a smoker, gloves or a honey tank. The product draft
carries `hiveSystems` per variant; an unknown code is rejected with
`INVALID_REFERENCE`, a malformed one with `VALIDATION_FAILED`. Every catalog
document lists the systems of each variant in the order of the systems.

**The filter keeps what fits**

`GET /api/v1/products?hive=<code>` keeps a product when one of its active
variants is made for that system, or when none of them is made for a particular
system (`product_fits_hive`). The filter narrows the base set like the text
search, so category, brand and price facets follow it. A shopper with a Dadant
hive therefore sees Dadant frames and smokers, and does not see Langstroth–Root
bodies.

**Every answer is explained**

The product page lists all systems with their frame sizes and says for each one
whether the product fits it and, when only some variants fit, which ones. The
catalog shows the frame size under each system in the filter. The home page
cards of the three systems open the catalog with this filter.

## Consequences

- The demo catalog names the systems of its variants; `npm run demo:seed` adds
  them to products created before this change.
- A server older than this change sends no `hiveSystems`; the storefront and the
  admin then hide the filter and the editor controls instead of failing.
- Compatibility by other measures (the number of frames in a body, the size of
  an extractor cassette) is not modelled. It can extend the same tables when
  the budget-aware apiary configurator needs it.
