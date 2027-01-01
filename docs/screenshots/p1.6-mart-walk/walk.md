# P1.6 mart stock walk on the phone (session 2), 1 Jan 2027 (UTC)

Stack on `799d558` plus PR #167 (stock item search by SKU or barcode), Android phone through Metro.
Seed tenant only. Session 1's earlier walk data was left as it was.

| Step                                                                                        | Who                       | Result                                                                                                                                        |
| ------------------------------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Receive PO-00003 in two parts, juice in two expiry dates (r2, r3)                           | storekeeper               | part 1: juice 4 + 4 on two dates, biscuits 5; part 2: juice 12, biscuits 5. Order fully received.                                             |
| Receive PO-00004 12 against 10 ordered, more than 10% above (r4, r5)                        | storekeeper, then manager | waits for approval; the manager approves in the back office; chocolate 20 to 32                                                               |
| Count screen with goods waiting (c1)                                                        | storekeeper               | says "12 piece are waiting for approval. Do not count them."                                                                                  |
| Count while the shop sells; one offline sale sent after the count                           | cashier, storekeeper      | ledger: sale -1, count -1, correction +1, so stock = what was counted (43); a later sale brings it to 42                                      |
| Write-off below the limit (wo1)                                                             | storekeeper               | plantain ×1 damaged, ₦120: posts at once                                                                                                      |
| Write-off above the limit (wo2)                                                             | storekeeper               | coolant ×3 expired, ₦5,400 against a temporary ₦5,000 limit: waits; the manager gets 409 ABOVE_YOUR_LIMIT; the owner approves                 |
| Theft below the limit                                                                       | storekeeper, manager      | waits whatever its value; the manager approves                                                                                                |
| Transfer to Lekki (t1)                                                                      | storekeeper               | plantain ×5 sent; Ikeja 26 to 21                                                                                                              |
| Transfer arrival with a difference                                                          | owner                     | Lekki has no phone: recorded through the back office API, 4 of 5, "one pack crushed"; status received with differences; Lekki plantain 0 to 4 |
| Storekeeper never sees average costs, supplier balances or bank details                     | storekeeper               | API: average cost and bank fields null, balances 403; phone database holds none of these fields                                               |
| #135: open shift with "Sell shop items" under the takings; till search with prices (p135-*) | attendant                 | shown; the attendant's till lists forecourt items only (POS-12)                                                                               |
| Adjustment limit restored                                                                   | owner                     | back to ₦20,000                                                                                                                               |

## Hand count from the walk notes

| Item           | From the notes                        | Server |
| -------------- | ------------------------------------- | ------ |
| Chocolate      | 20 counted + 12 received              | 32     |
| Biscuits       | 44 − 1 offline sale − 1 later sale    | 42     |
| Juice          | 44                                    | 44     |
| Plantain chips | 28 − 1 damaged − 1 theft − 5 to Lekki | 21     |
| Coolant        | 10 − 3 expired                        | 7      |

All match.

## Findings, not fixed here

- "Received lately" is empty once an order is fully received (sync rules keep receipts only while the order is open).
- The second expiry card's "Left to receive" shows the full quantity, not what is left after the first card.
- The unit name is not pluralised ("3 piece").
- The manager cannot record an arrival at Lekki (not assigned to that station).
