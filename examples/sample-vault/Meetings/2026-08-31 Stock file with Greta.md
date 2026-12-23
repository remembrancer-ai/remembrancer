---
types:
  - meeting
date: 2026-08-31
project:
  - "[[Northwind Online Ordering]]"
people involved:
  - "[[Greta Sorensen]]"
  - "[[Lee Okafor]]"
---
How we get products and stock from Northwind's system.

## Facts

- A file with 3,100 products is exported every night at 2:00.
- 412 products have no photo.
- Shelf counts for packaged goods are right about 98% of the time. For fresh produce it is closer to 94%.

## Decisions

- We read the nightly file and do not connect to the live system. [[Greta Sorensen]] will not risk the tills for this, and she is right.
- A product with fewer than three left is shown as "ask in store".

## Next steps

- Tomas's team takes the missing photos, starting with the 100 best sellers.
- Lee checks produce again once the pilot has run.
