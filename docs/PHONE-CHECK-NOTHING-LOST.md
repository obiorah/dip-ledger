# Phone check: nothing lost, nothing double (NFR-02)

For the PC session, on a real phone with the API on the PC. The server's half is proven by `apps/api/test/sync/nothing-lost.test.ts`
with the app's own upload code. These steps are for what only a phone can show: Android stops the app, the battery goes, the radio
comes and goes. Use the release build and a business with a pump and the shop.

1. Sign in as an attendant, wait for "Online", then switch on aeroplane mode.
2. Open a shift and sell 30 times in every way of paying. Note the totals for cash, card and transfer.
3. In the middle of a sale, hold the power button and restart the phone. Unlock with the PIN, still offline: all saved sales are there.
4. Sell 10 more times. Stop the app in Android's settings ("Force stop") and open it again: the number still to send has not changed.
5. Leave the phone offline for 72 hours, screen off, with one unlock and one sale a day. Just before the 72 hours the PIN still
   opens the app; after them it asks for a connection (DEV-07). Nothing of the queue is gone.
6. Switch aeroplane mode off. As soon as the number still to send goes down, force stop the app. Do this three times.
7. Open the app and let it finish. "Needs attention" is empty, and nothing is left to send.
8. Close the shift. Compare the three totals on the phone with the web and with your notes: the same, to the kobo.
9. Do steps 1, 2 and 8 on two phones at once, one at the pump and one in the shop, 8 hours offline. Connect the second one first.
10. On the web, "Needs attention" is empty too, and the audit log has each sale once, with the time it was made and the time it came in.
