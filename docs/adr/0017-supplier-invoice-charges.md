# 0017: A supplier's invoice has lines besides its goods

- Status: accepted (CTO, 2 January 2027), P1.7 (INV-12)
- Date: 2 January 2027

## Context

An invoice was worth exactly its goods received. Suppliers add a delivery charge or take off a discount, so the balance in
Dip Ledger and the supplier's own did not agree.

## Decision

- An invoice is worth its receipts plus lines of their own (`supplier_invoice_charges`): a delivery charge, another charge or
  a discount. Each is typed above zero with a note; the kind says which way it counts (`supplierInvoiceKobo`).
- The due amount, payments, statement, ageing and balance use the whole amount.
- A discount never makes an invoice negative. It may bring it to nothing: such an invoice owes nothing.
- The lines do not change what the goods cost, nor the margin. The page says so. `TODO(PRD-GAP)`: should they?
- As the rest of an invoice, the lines are never changed: a wrong invoice is voided and recorded again.
