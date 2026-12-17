# ADR 0015: Apiary configurator

Status: Accepted

## Context

A beginner who wants two colonies on Dadant hives does not know what to buy
first, how many frames a hive takes or what fits a budget of 15 000 lei. The
shop sells all of it, but the catalog answers only one product at a time.
Milestone 4 asks for a budget-aware apiary configurator whose answer is
server-owned, deterministic and explainable, without an external model.

## Decision

The configurator is migration `0018_apiary_kit.sql`, `GET /api/v1/apiary-kit`
in the catalog module, the storefront page `/{locale}/configurator/` and one
field in the admin product editor.

**The places of an apiary are a rule of the shop**

`apiary_slots` lists fifteen places in the order they are filled: hive, brood
frames, wax foundation, smoker, hive tool and face protection are required;
gloves, feeder, feed, honey super, super frames, extractor, uncapping knife,
honey tank and swarm box follow while the budget lasts. Each place counts its
units per colony, per frame of every hive (`hive_systems.frames_per_hive`: 12,
10 and 20) or once for the apiary, and says in both languages why a beginner
needs it. Supers and super frames exist only for systems with supers, and super
frames are bought only with supers. Staff do not edit the places; a change comes
with a migration, like the hive systems of ADR 0014.

**Staff say which product fills which place**

A product names its place (`products.apiary_slot`, null keeps it out) and every
variant its pack size (`product_variants.pack_size`): a box of ten frames covers
ten units. A draft without these keys keeps the stored values, so an older admin
does not clear them.

**The cheapest product that fits and is in stock**

For each place `apiary_pick` takes the active variants of active products of
that place that fit the hive system (ADR 0014: made for it, or for no particular
system), have the whole quantity in stock, and costs the packs needed at the
running sale price. The cheapest total wins; a larger pack and then the SKU break
ties, so the same request gives the same kit.

**Required first, the rest within the budget**

`apiary_kit` always lists the required places, so a short budget still shows
what the apiary costs, the shortfall and the largest number of colonies the
budget covers. Optional places are added in their order while they fit. Every
place that is not in the kit says why: owned by the customer, over budget (with
its cost), nothing in stock, no supers for this system, or a place it needs is
missing. Each line says how its quantity was counted.

**The storefront explains and sells the kit**

The form is a GET request rendered on the server, so it works without
JavaScript and a kit can be shared as a link. A line reads like «12 рамок на
улей × 2 семьи = 24 штуки, 3 упаковки по 10». One button adds the whole kit to
the cart on top of what is already there.

## Consequences

- The demo catalog names the place of every product; `npm run demo:seed` adds
  places and pack sizes to products created before this change.
- The kit is a suggestion: quantities change in the cart and another size on
  the product page. Clothing sizes are not chosen: of sizes at the same price
  the first SKU is taken.
- Hives with several bodies per colony, frames mixed from different packs and
  cheaper combinations of two variants are not modelled.
- The kit is computed from the catalog on every request; a much larger catalog
  would need a cache.
