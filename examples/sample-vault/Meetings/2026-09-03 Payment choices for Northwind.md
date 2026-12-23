---
types:
  - meeting
date: 2026-09-03
project:
  - "[[Northwind Online Ordering]]"
people involved:
  - "[[Dana Whitfield]]"
  - "[[Ines Duarte]]"
  - "[[Lee Okafor]]"
---
Pay online, or pay at pickup?

- Paying at pickup is simpler to build, but Tomas expects a queue at the side door.
- Paying online means refunds when an item is missing.
- [[Ines Duarte]] confirmed that refunds cost nothing and arrive in two to three days.

## Decision

Pay online when ordering. If an item is left out or costs less, the difference is refunded without anyone asking. Phone customers give their card details to the same system, through Jon's team.

We use [[Acme Payments]], as the studio does. Fees are 1.4% plus 20 cents.
