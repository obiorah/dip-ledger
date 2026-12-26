// POS-02: a hardware barcode scanner types like a keyboard: the code's characters in a burst, then Enter.
// The till keeps a hidden field focused to catch it with no field of the cashier's in focus (an Android
// app gets no key presses without one). A field for an amount refuses a burst, so a scan never types into
// an amount; PINs have no text field at all (PLT-05).

/** A person types slower than this between characters; a scanner is much faster. */
export const SCANNER_GAP_MS = 50;
/** The shortest code a scanner sends (EAN-8). */
export const SCANNER_MIN_LENGTH = 6;

/**
 * POS-02: whether a change to a field came from a scanner: several characters at once (one event), or a
 * new character within SCANNER_GAP_MS of the one before, making a run of SCANNER_MIN_LENGTH or more.
 */
export class BurstDetector {
  private last = 0;
  private run = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** Call with the field's text before and after each change; true when it looks like a scan. */
  isBurst(before: string, after: string): boolean {
    const at = this.now();
    const added = after.length - before.length;
    const quick = at - this.last <= SCANNER_GAP_MS;
    this.last = at;
    if (added <= 0) {
      this.run = 0;
      return false;
    }
    this.run = quick ? this.run + added : added;
    return added >= SCANNER_MIN_LENGTH || this.run >= SCANNER_MIN_LENGTH || /[\r\n]/.test(after);
  }

  /** The characters typed in the current quick run: equal to the last change at the start of a run. */
  get running(): number {
    return this.run;
  }
}

/** The code a scanner typed, without the Enter or Tab it ends with; null when nothing is left. */
export function scannedCode(text: string): string | null {
  const code = text.replace(/[\r\n\t]/g, '').trim();
  return code.length > 0 ? code : null;
}
