# ADR 0036: what leaves to GlitchTip and PostHog

Date: 1 Jan 2027. Status: accepted (CTO's reply 3, PR 3). Serves NFR-08, NFR-13 and ONB-08.

## The problem

Errors must reach somebody, and the time from sign-up to the first closed shift must be measured. Both mean that something
about our customers' work leaves the server. An error message quotes what it choked on, which can be a name, an amount or a token.

## Decision: errors

`packages/error-reports` is the only code that talks to GlitchTip. The API, the worker, the back office and the console use
it; there is no Sentry package for Nest or Next.js, as those collect requests, cookies, clicks and queries by themselves.

- **An allow-list.** A new event is built from named parts and everything else is left behind: the kind of error, its cleaned
  message, file, function and line, the release, the environment, and the tags app, route pattern, method, status, business id,
  logger, and for the database its code, table and constraint. No request, header, cookie, address, user, query or click.
- **The message is cleaned**: what stands in quotes, numbers, emails, links, keys and tokens, whatever follows a word like
  password or code, and words that look like a name become `[…]`. Of a failed query only the code, table and constraint stay.
- The business id is random and says nothing outside our database, but it lets us find whom to help (ARCHITECTURE.md).
- What is logged as an error is reported, so nobody has to think of it. A warning is not. A refusal (4xx) is not.
- The same error is sent once a minute at most, so that a fault in a loop does not fill the disk of GlitchTip.
- Without `GLITCHTIP_DSN` nothing is sent, and GlitchTip being away changes nothing for who is working.
- The release is the commit, read when the image is built (`scripts/release.mjs`).

**What it cannot do:** a name in small letters, without quotes, in the middle of a sentence looks like any other word and would
pass. So an error message of ours never holds a name. GlitchTip keeps events for 30 days, on our own server.

## Decision: the first steps

- The **worker** sends them, nobody's browser or phone. A business gets a row in `first_steps` with a random id when it signs up;
  only who can read our database can tell which business that is.
- Five events: signed up, station set up, first phone registered, first shift opened, first shift closed. With each go the time it
  happened, the minutes since the sign-up and the environment, and nothing more.
- The times are read from the records, not noted at the moment. So a shift recorded offline counts from when it happened, and
  nothing is lost while PostHog is away: it is tried again, with the same event id.
- A business made in another way, by the seed or as sample data (ADR 0034), has no row and never counts. Nor do businesses from
  before this change.
- Without `POSTHOG_KEY` nothing is sent. PostHog's own code is in none of our apps, so it cannot record a screen or a click.
- PostHog sees the address of our server and no other. It is told not to work out a place from it.

## Decision: the station app (2 Jan 2027, CTO's reply of that day, PR 4)

This section first said that `@sentry/react-native` would come with the next native build. It does not come:

- Its native half sends a crash by itself, with the phone's name, memory, network and more, and our cleaning never sees that
  event. The allow-list above would not hold.
- It starts with the app, and a cold start is measured (PERF-2).

So the phone uses the same cleaning and only the part of the SDK that writes the message (`@sentry/core`), loaded when there is
something to send. No native code is added.

- **What counts:** an error nobody caught, a promise nobody caught, a screen that could not be drawn, and the places where the app
  goes on after a fault (reading the phone's records, sending photos, the last upload). No connection and a refusal of our
  API do not count. After a screen that could not be drawn the app offers to open again, where it used to stop.
- **What goes:** as above, with the release `station@<version>+<commit>` and the business id. Nobody's name or staff number.
- **Offline errors wait** in a file of the app, already cleaned: the newest 20, for 14 days. They go when the server was
  reached, one by one.
- **A sale goes first:** the error is looked at two seconds after it happened. Only an error that ends the app is written at once.
- **What it cannot do:** a crash in native code (the database, the printer) stops the app without a word to us. Android's own log on
  the phone has it (`adb logcat -b crash`).
- A build's stack has places in one file, `index.android.bundle`. The source map of that build turns them into our files, so keep
  it with the APK (docs/PHONE-CHECK-0.3.0.md).
