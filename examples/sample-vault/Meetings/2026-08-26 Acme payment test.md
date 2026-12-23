---
types:
  - meeting
date: 2026-08-26
project:
  - "[[Acme Payments Migration]]"
people involved:
  - "[[Ines Duarte]]"
  - "[[Mina Castell]]"
---
We sent one real invoice for $1 to ourselves.

## What went wrong

The invoice number was cut off after ten characters, so the payment could not be matched to the invoice. Ours have fourteen.

## Fix

Ines changed a setting on their side while we were on the call. The second test was fine.

## Decision

Go ahead with the 23 recurring invoices.
