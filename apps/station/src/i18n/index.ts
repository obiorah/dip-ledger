import { en } from './en';

export type StringKey = keyof typeof en;
export type Strings = Readonly<Record<StringKey, string>>;

/** The languages the app has. More come in Phase 3 (L10N-01). */
const strings: Strings = en;

/** L10N-01: the string for `key`, with each `{name}` replaced from `params`. */
export function t(key: StringKey, params: Readonly<Record<string, string | number>> = {}): string {
  return strings[key].replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name]) : whole,
  );
}
