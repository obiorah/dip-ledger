/**
 * At most `places` of these at once in this process; the others wait, first come first served. What waits holds no
 * database connection.
 */
export class Turns {
  private free: number;
  private readonly waiting: (() => void)[] = [];

  constructor(places: number) {
    this.free = places;
  }

  async take<T>(work: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free -= 1;
    else await new Promise<void>((go) => this.waiting.push(go));
    try {
      return await work();
    } finally {
      // The place goes straight to the next one, so nobody who comes now is served before it.
      const next = this.waiting.shift();
      if (next) next();
      else this.free += 1;
    }
  }
}
