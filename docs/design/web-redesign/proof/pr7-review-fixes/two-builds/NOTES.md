# Every page, main 86436af beside this PR

Same demo data and the same day for both builds. `compare.json` lists the changed pixels per view; the page-head clock is masked.

Changed outside the clock, 11 views:

- **Home and Shifts, owner and manager, 1440 and 390:** intended. Shifts carried from earlier days are listed, the cards have the new figure sizes, Needs you has the new wording, and the spacing follows the mockup.
- **manager/notifications, 1440 and 390:** intended. A meter reading is now written 1,512.5 and 1,500.0 (`notifications-reading-main.png`, `notifications-reading-this-pr.png`).
- **manager/attention-1440:** timing only. The Shifts menu badge "5" had not loaded yet when main's screenshot was taken. The page itself is unchanged.

Every other page and inner view is unchanged at 1440 and 390, including `staff--manage` and `station--change`.
