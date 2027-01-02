import type { ErrorEvent, Event, StackFrame } from '@sentry/core';

// NFR-13, NFR-08 (ADR 0036): what may leave for GlitchTip. Nothing is taken out of the SDK's event: a new one is
// made from the few things named here, so whatever a later version of the SDK adds stays at home.

/** The tags an event may carry. Ids and code names only, never what somebody typed. */
const TAGS = [
  'app',
  'route',
  'method',
  'status',
  'tenant_id',
  'logger',
  'db_code',
  'db_table',
  'db_constraint',
] as const;
export type ReportTags = Partial<Record<(typeof TAGS)[number], string | number | null>>;

const TAG_VALUE = /^[A-Za-z0-9_:./*()[\]-]{1,200}$/;
const MASK = '[…]';
const MAX_TEXT = 300;
/** How much of a message is looked at: more than is kept, and little enough to be quick whatever it holds. */
const MAX_READ = 1000;

/** Words that start or carry a technical message. Any other capitalised word may be somebody's name. */
const KNOWN_WORDS = new Set(
  (
    'A An And API Access Aborted Admins Array Bad Billing Cannot Can Connection Connecting Could Counted Database ' +
    'Deactivating Email Empty Error Expected Export Expo Expired Failed Fetch File Function HTTP Hydration ' +
    'I Import In Invalid Invariant Invoice It JSON Job Key Load Loading Map Maximum Minified Missing Network No ' +
    'Not Null Number Object Open Out Page Payment Payments Paystack Permission Postgres PowerSync Promise ' +
    'Property Provider Purchase Push Queue React Reading Receipt Redis Reference Refused Request Response SQL ' +
    'Sale Script Server Set Shift Socket Storage String Symbol Syntax TLS TCP Text The There This Timeout Timed ' +
    'Too Try Type URL Undefined Unexpected Unhandled Unknown Unsafe Unsupported Value Version Web Worker'
  ).split(' '),
);

/** Words after which the message names a piece of code or of the database, so the name in quotes may stay. */
const CODE_NAME =
  /\b(reading|setting|property|relation|column|constraint|table|index|function|type|role) ["'`]([a-z_$][\w$.]{0,80})["'`]/g;

const SECRET_WORD =
  '(pass\\w*|pin|code|otp|token|secret|key|authorization|bearer|cookie|cvv|card|name|phone|email|address|payee|user|customer)';
/** What follows such a word, two words at most, but never the next such word: what follows that one must go too. */
const AFTER_SECRET_WORD = new RegExp(
  `\\b${SECRET_WORD}(\\s*[:=]\\s*|\\s+is\\s+)\\S+(\\s+(?!${SECRET_WORD.replace('(', '(?:')}\\b)\\S+)?`,
  'gi',
);

/**
 * An error's own words, without what they may quote: everything in quotes or brackets, addresses, every word with
 * a digit in it, long codes, what follows a word like "password", and capitalised words that are not known.
 */
export function cleanText(text: string): string {
  // Drizzle puts the whole query and its values in the message; the database's own error comes beside it.
  if (/^Failed query\b/.test(text)) return 'Failed query';
  const kept: string[] = [];
  const keep = (value: string) => `\uE000${kept.push(value) - 1}\uE000`;
  let out = text.slice(0, MAX_READ).normalize('NFC').replaceAll('\uE000', ' ');
  out = out.replace(CODE_NAME, (_, before: string, name: string) => keep(`${before} "${name}"`));
  out = out
    // The closing mark may be missing, where the message was cut off.
    .replace(/"[^"]*("|$)|`[^`]*(`|$)|“[^”]*(”|$)|‘[^’]*(’|$)/g, MASK)
    .replace(/(^|[\s(=:,[])'[^']*('|$)/g, `$1${MASK}`)
    .replace(/\((?!\uE000\d+\uE000\))[^()]*\)/g, MASK)
    .replace(/[{[](?!…\])[^\n]*$/gm, MASK)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, MASK)
    .replace(/\S+@\S+/g, MASK)
    .replace(/\bbearer\s+\S+/gi, MASK)
    .replace(AFTER_SECRET_WORD, `$1$2${MASK}`)
    // A word with a digit: amounts, phone numbers, ids, times, codes. The marks above hold digits too.
    .replace(/[^\s\uE000]*\d[^\s\uE000]*(?=\s|$)/g, MASK)
    .replace(/[^\s\uE000]{32,}/g, MASK)
    .replace(/\p{Lu}[\p{L}\p{M}'’-]*/gu, (word) => (isKnown(word) ? word : MASK));
  return out
    .replace(/\uE000(\d+)\uE000/g, (_, at: string) => kept[Number(at)] ?? MASK)
    .replace(/(\[…\][\s,.;:]*){2,}/g, `${MASK} `)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TEXT);
}

/** ECONNREFUSED and the like are the system's own codes. */
const isKnown = (word: string) =>
  KNOWN_WORDS.has(word) ||
  /^(?:E(?:CONN\w+|TIMEDOUT|PIPE|NOTFOUND|HOSTUNREACH|NETUNREACH|ADDRINUSE|NOENT|ACCES|NOSPC|MFILE)|[A-Z][a-z]+Error|TypeError)$/.test(
    word,
  );

/** A source file of ours or of a package. A page's own address can hold an invitation's code, so it never goes. */
function cleanFile(filename: string | undefined): string {
  const path = (filename ?? '').replace(/[?#].*$/, '');
  if (/^node:[\w/]+$/.test(path)) return path;
  // The station app's code is one file.
  if (/(?:^|\/)index\.android\.bundle$/.test(path)) return 'index.android.bundle';
  const at = path.search(/\/(?:_next|apps|packages|node_modules|dist|src)\//);
  return at < 0 ? '[page]' : path.slice(at + 1, at + 301);
}

function cleanFrame(frame: StackFrame): StackFrame {
  const name = frame.function ?? '';
  return {
    filename: cleanFile(frame.filename),
    function: /^[\w$.<> [\]]{1,120}$/.test(name) ? name : '?',
    lineno: frame.lineno,
    colno: frame.colno,
    in_app: frame.in_app,
  };
}

export function cleanTags(tags: Readonly<Record<string, unknown>> = {}): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const name of TAGS) {
    const value = String(tags[name] ?? '');
    if (TAG_VALUE.test(value)) clean[name] = value;
  }
  return clean;
}

export function cleanEvent(event: Event): ErrorEvent {
  const type = (name: string | undefined) =>
    /^[A-Za-z]\w{0,60}$/.test(name ?? '') ? name : 'Error';
  const exceptions = event.exception?.values;
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: event.platform,
    level: event.level,
    release: event.release,
    environment: event.environment,
    tags: cleanTags(event.tags),
    ...(event.message ? { message: cleanText(event.message) } : {}),
    ...(exceptions
      ? {
          exception: {
            values: exceptions.slice(-5).map((each) => ({
              type: type(each.type),
              value: cleanText(each.value ?? ''),
              ...(each.stacktrace?.frames
                ? { stacktrace: { frames: each.stacktrace.frames.slice(-50).map(cleanFrame) } }
                : {}),
            })),
          },
        }
      : {}),
  };
}

const AGAIN_AFTER_MS = 60_000;
const MOST_A_MINUTE = 30;

/** The same error at most once a minute, and no flood: a database that is away fails every request. */
export function notTooOften(now: () => number = Date.now): (event: ErrorEvent) => boolean {
  const seen = new Map<string, number>();
  return (event) => {
    const at = now();
    for (const [key, when] of seen) if (at - when >= AGAIN_AFTER_MS) seen.delete(key);
    const last = event.exception?.values?.at(-1);
    const frame = last?.stacktrace?.frames?.at(-1);
    const key = [
      event.message,
      last?.type,
      last?.value,
      frame?.filename,
      frame?.lineno,
      event.tags?.route,
    ].join('|');
    if (seen.has(key) || seen.size >= MOST_A_MINUTE) return false;
    seen.set(key, at);
    return true;
  };
}
