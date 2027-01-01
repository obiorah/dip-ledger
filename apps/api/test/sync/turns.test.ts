import { describe, expect, it } from 'vitest';
import { Turns } from '../../src/common/turns.js';

describe('the turns of the phones’ uploads', () => {
  it('NFR-02 does a few at a time, in the order they came, and goes on after one that fails', async () => {
    const turns = new Turns(2);
    const order: number[] = [];
    let now = 0;
    let most = 0;
    const work = (n: number) =>
      turns.take(async () => {
        order.push(n);
        most = Math.max(most, (now += 1));
        await new Promise((done) => setTimeout(done, 2));
        now -= 1;
        if (n === 1) throw new Error('refused');
        return n;
      });
    const all = await Promise.allSettled([0, 1, 2, 3, 4, 5].map(work));
    expect(most).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4, 5]);
    expect(all.filter((each) => each.status === 'rejected')).toHaveLength(1);
    expect(await work(6)).toBe(6);
  });
});
