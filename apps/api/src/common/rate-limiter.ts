import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { jobsCaptured, redisUrl } from '../notifications/job-queue.js';
import { sha256 } from '../auth/tokens.js';
import { clientAddress, connectionOf } from './client-address.js';
import type { ApiRequest } from './http.js';

const HOUR_SECONDS = 3600;

/** Limits per internet address and hour. Generous: a mobile network puts many customers behind one address. */
const ADDRESS_LIMITS = {
  signUp: { most: 20, what: 'sign-ups' },
  /** Sign-in and password codes asked for by email. */
  emailCode: { most: 30, what: 'codes asked for' },
  /** Wrong passwords, codes, invitations and registration codes; a right one is taken off again. */
  secret: { most: 100, what: 'wrong tries' },
  consoleSecret: { most: 20, what: 'wrong tries' },
} as const;
export type AddressLimit = keyof typeof ADDRESS_LIMITS;

/** Emails an hour, to one address and from one business. Receipts of days offline come all at once. */
const INBOX_LIMITS = {
  invitation: { toOne: 5, ofOne: 60, name: 'invitations' },
  purchaseOrder: { toOne: 20, ofOne: 200, name: 'purchase orders' },
  receipt: { toOne: 20, ofOne: 2000, name: 'receipts' },
} as const;
export type InboxLimit = keyof typeof INBOX_LIMITS;

/** Counts in one step, and starts the hour with the first. */
const COUNT = `local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return {n, redis.call('TTL', KEYS[1])}`;
/** Never makes a key that has just run out: it would have no end. */
const TAKE_OFF = `if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('DECR', KEYS[1]) end`;

interface Counted {
  count: number;
  secondsLeft: number;
}

/**
 * ONB-01: counts in Redis, for every API process together. While Redis is away each process counts for itself, so
 * nobody is kept out by that and the limits per email address, which are in Postgres, hold as always.
 */
@Injectable()
export class RateLimiter implements OnModuleDestroy {
  private readonly logger = new Logger(RateLimiter.name);
  private readonly redis: Redis | null = null;
  private readonly own = new Map<string, { count: number; endsAt: number }>();

  constructor() {
    if (jobsCaptured()) return;
    this.redis = new Redis(redisUrl(), {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      commandTimeout: 500,
    });
    this.redis.on('error', (error) => this.logger.error(`Redis: ${error.message}`));
  }

  /**
   * Runs `work` unless this address has used up its hour. With `failuresOnly` it is taken off again when `work`
   * succeeds. It is counted before the work and not after, so requests sent together cannot pass the limit.
   */
  async perAddress<T>(
    request: ApiRequest,
    limit: AddressLimit,
    work: () => Promise<T>,
    failuresOnly?: (result: T) => boolean,
  ): Promise<T> {
    const { most, what } = ADDRESS_LIMITS[limit];
    const key = `address:${limit}:${connectionOf(clientAddress(request))}`;
    const { count, secondsLeft } = await this.count(key);
    if (count > most) throw tooMany(`Too many ${what} from this internet connection`, secondsLeft);
    const result = await work();
    if (failuresOnly?.(result)) await this.takeOff(key);
    return result;
  }

  /** At most `most` an hour of something that has no address, such as codes to one email address. */
  async perHour(
    name: string,
    most: number,
    message: string,
    code = 'TOO_MANY_CODES',
  ): Promise<void> {
    const { count, secondsLeft } = await this.count(name);
    if (count > most) throw tooMany(message, secondsLeft, code);
  }

  /**
   * NFR-04: emails that somebody in a business has us send to an address they type. Limited for the address, whichever
   * business asks, so nobody can fill a stranger's inbox with them, and for the business.
   */
  async perInbox(what: InboxLimit, tenantId: string, email: string): Promise<void> {
    const { toOne, ofOne, name } = INBOX_LIMITS[what];
    const inbox = sha256(email.trim().toLowerCase());
    await this.perHour(
      `${what}:${inbox}`,
      toOne,
      `We sent ${toOne} ${name} to this address`,
      'TOO_MANY_EMAILS',
    );
    await this.perHour(
      `${what}:${tenantId}`,
      ofOne,
      `Your business sent ${ofOne} ${name}`,
      'TOO_MANY_EMAILS',
    );
  }

  /** True the first time in an hour. */
  async firstThisHour(name: string): Promise<boolean> {
    return (await this.count(name)).count === 1;
  }

  private async count(name: string): Promise<Counted> {
    const key = `dip-ledger:limit:${name}`;
    if (this.redis)
      try {
        const [count, left] = (await this.redis.eval(COUNT, 1, key, HOUR_SECONDS)) as [
          number,
          number,
        ];
        return { count, secondsLeft: left };
      } catch (error) {
        this.logger.error(`Counted in this process, not in Redis: ${String(error)}`);
      }
    const now = Date.now();
    let counted = this.own.get(key);
    if (!counted || counted.endsAt <= now) {
      if (this.own.size > 10_000)
        for (const [old, { endsAt }] of this.own) if (endsAt <= now) this.own.delete(old);
      counted = { count: 0, endsAt: now + HOUR_SECONDS * 1000 };
      this.own.set(key, counted);
    }
    counted.count++;
    return { count: counted.count, secondsLeft: Math.ceil((counted.endsAt - now) / 1000) };
  }

  private async takeOff(name: string): Promise<void> {
    const key = `dip-ledger:limit:${name}`;
    const counted = this.own.get(key);
    if (counted && counted.count > 0) counted.count--;
    await this.redis?.eval(TAKE_OFF, 1, key).catch(() => undefined);
  }

  onModuleDestroy(): void {
    this.redis?.disconnect();
  }
}

function tooMany(what: string, secondsLeft: number, code = 'TOO_MANY_FROM_ADDRESS'): HttpException {
  const byAddress = code === 'TOO_MANY_FROM_ADDRESS';
  const minutes = Math.max(1, Math.ceil(secondsLeft / 60));
  return new HttpException(
    {
      code,
      message:
        `${what} in the last hour. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}` +
        (byAddress ? ', or use another connection, such as mobile data instead of Wi-Fi.' : '.'),
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}
