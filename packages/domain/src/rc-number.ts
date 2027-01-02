// PLT-14, BIL-07: a business's number at the Corporate Affairs Commission.

/** "RC 4711", whether the owner typed "4711", "RC4711" or "rc 4711". A business name's "BN 123" stays as it is. */
export function rcText(rcNumber: string): string {
  const typed = rcNumber.trim();
  const own = /^([A-Za-z]{2})[\s:.-]*(\d.*)$/.exec(typed);
  return own ? `${own[1]!.toUpperCase()} ${own[2]}` : `RC ${typed}`;
}
