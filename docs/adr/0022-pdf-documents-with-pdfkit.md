# 0022: Documents as PDF with pdfkit and the brand's faces as static TTFs

- Status: accepted by the CTO (29 December 2026); proposed 28 December 2026, P1.6 PR 2 (INV-02, NFR-25). P1.7's reports use the same library.
- Date: 28 December 2026
- Builds on: NFR-25 (branded outputs take the brand tokens; tenant documents are headed by the tenant).

## Context

INV-02 asks for a purchase order "emailed to the supplier as PDF". P1.7 adds reports that are downloaded as
PDF. Both are tenant documents under NFR-25: headed by the business's name, in the brand's colours and faces
(Plus Jakarta Sans, Inter, IBM Plex Mono), with Dip Ledger only as a small "Powered by" mark, and the naira
sign ₦ must print. No paid service may be added. The API and the worker are Node; no headless browser runs
on the VPS today, and one would be heavy for a small server.

## Decision

1. **pdfkit** (MIT, maintained, pure JavaScript, no native module and no browser) draws every PDF the server
   makes. `apps/api/src/mart/purchase-order-pdf.ts` is the first; P1.7's reports follow its layout helpers.
2. **Colours come from `@dip-ledger/ui`'s tokens**; the API now depends on that package. No colour is written
   in the PDF code.
3. **The faces are static TTFs** in `apps/api/assets/fonts`, made from the same variable WOFF2 files the web
   serves (`apps/web/app/fonts`) with fontTools' instancer (`assets/fonts/tools/static.py`). pdfkit's font
   subsetter fails on WOFF2 (`loca` missing), and a static instance keeps the PDF small. Each face's OFL
   licence is beside it. All four have ₦ (U+20A6); a test asserts it is in the files.
4. **A PDF is made when it is asked for** (`GET /mart/purchase-orders/:id/pdf`) or when the worker emails it.
   It is never stored: it is drawn from the order, whose lines never change.
5. **Emails go through the worker, once.** `purchase_order_emails` holds one row per request; a job names
   the row; the mailer takes an advisory lock and sends only a `pending` row, as receipt emails do (POS-07).
   `MailService` gained attachments for this.

## Gaps (TODO(PRD-GAP))

- **A typed cost includes VAT.** The PRD does not say whether an order's or a receipt's unit cost is with or
  without VAT. Until it does, it is what the business pays, VAT included; the form and the PDF say so.
- **A wrong order is cancelled and made again.** INV-02 does not say an order can be edited; its lines never
  change, so the supplier's copy and the receipts against it always agree.
- **Who keeps suppliers:** `supplier.manage` (owners and accountants) adds and changes them. Anyone who may
  order sees their names and contacts, never their bank details or terms.

## Consequences

- A new face or weight means making its static TTF with the tool and adding it with its licence.
- The API image must carry `assets/` beside `dist/` (the code finds the faces at `../../assets/fonts`).
