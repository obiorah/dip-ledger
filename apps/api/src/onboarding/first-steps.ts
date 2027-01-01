import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { asc, eq, firstSteps, inArray, sql, type TenantDatabase } from '@dip-ledger/db';
import { createHash } from 'node:crypto';
import { TENANT_DATABASE } from '../database/database.module.js';
import { jobsCaptured } from '../notifications/job-queue.js';

// ONB-08 (ADR 0036): how long a new business takes from its sign-up to its first closed shift, told to PostHog.
// The times come from the records themselves, as for the setup checklist, so a shift recorded offline counts from
// when it happened, and nothing is lost while PostHog or the worker is away. What leaves is in `capture` below and
// nowhere else: a random id, the name of the step, when, and how many minutes after the sign-up.

export const FIRST_STEPS = [
  'signed up',
  'station set up',
  'first phone registered',
  'first shift opened',
  'first shift closed',
] as const;
export type FirstStep = (typeof FIRST_STEPS)[number];

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const AT_ONCE = 50;
const DEFAULT_URL = 'https://eu.i.posthog.com';

/** Often in the first hours, when the minutes matter to nobody but the chart; later a few times a day. */
export const lookAgainAt = (signedUpAt: Date, now: Date): Date =>
  new Date(
    now.getTime() +
      Math.min(DAY / 4, Math.max(MINUTE, (now.getTime() - signedUpAt.getTime()) / 100)),
  );

@Injectable()
export class FirstStepsWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(FirstStepsWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private busy: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(@Inject(TENANT_DATABASE) private readonly db: TenantDatabase) {}

  onApplicationBootstrap(): void {
    if (!jobsCaptured() && process.env.POSTHOG_KEY) this.tick();
  }

  private tick(): void {
    this.busy = this.sweep()
      // PostHog away is no fault of ours, and nobody has to get up for it: it is tried again.
      .catch((error: Error) => this.logger.warn(`First steps: ${error.message}`))
      .then(() => {
        if (!this.stopped) this.timer = setTimeout(() => this.tick(), MINUTE);
      });
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.busy;
  }

  async sweep(now = new Date()): Promise<void> {
    if (!process.env.POSTHOG_KEY) return;
    for (const row of await this.claim(now)) {
      const times = await this.times(row.tenantId);
      if (!times) continue;
      const signedUpAt = times['signed up']!;
      const due = FIRST_STEPS.filter((step) => times[step] && !row.sent.includes(step));
      if (due.length > 0)
        await capture(due.map((step) => event(row.anonymousId, step, times[step]!, signedUpAt)));
      const sent = [...row.sent, ...due];
      await this.db.withUser(null, (tx) =>
        tx
          .update(firstSteps)
          .set({
            sent,
            nextAt: sent.length === FIRST_STEPS.length ? null : lookAgainAt(signedUpAt, now),
          })
          .where(eq(firstSteps.tenantId, row.tenantId)),
      );
    }
  }

  /** Should this worker stop half way, or PostHog be away, they are taken up again in ten minutes. */
  private claim(now: Date): Promise<(typeof firstSteps.$inferSelect)[]> {
    return this.db.withUser(null, async (tx) => {
      const due = await tx
        .select()
        .from(firstSteps)
        .where(sql`${firstSteps.nextAt} <= ${now}`)
        .orderBy(asc(firstSteps.nextAt))
        .limit(AT_ONCE)
        .for('update', { skipLocked: true });
      if (due.length > 0)
        await tx
          .update(firstSteps)
          .set({ nextAt: new Date(now.getTime() + 10 * MINUTE) })
          .where(
            inArray(
              firstSteps.tenantId,
              due.map((row) => row.tenantId),
            ),
          );
      return due;
    });
  }

  /** When each step happened; null for one that has not. A station counts once it could sell fuel (ONB-03). */
  private times(tenantId: string): Promise<Record<FirstStep, Date | null> | null> {
    return this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const { rows } = await tx.execute<Record<FirstStep, string | null>>(sql`
        SELECT t.created_at AS "signed up",
          (SELECT min(greatest(
              s.created_at,
              (SELECT min(k.created_at) FROM tanks k WHERE k.station_id = s.id
                AND EXISTS (SELECT 1 FROM tank_calibration_rows r WHERE r.tank_id = k.id)),
              (SELECT min(n.created_at) FROM nozzles n JOIN pumps p ON p.id = n.pump_id
                WHERE p.station_id = s.id),
              (SELECT min(c.set_at) FROM prices c JOIN tanks k ON k.product_id = c.product_id
                WHERE k.station_id = s.id AND (c.station_id IS NULL OR c.station_id = s.id)
                  AND c.cancelled_at IS NULL)))
            FROM stations s
            WHERE EXISTS (SELECT 1 FROM tanks k JOIN tank_calibration_rows r ON r.tank_id = k.id
                WHERE k.station_id = s.id)
              AND EXISTS (SELECT 1 FROM pumps p JOIN nozzles n ON n.pump_id = p.id
                WHERE p.station_id = s.id)
              AND EXISTS (SELECT 1 FROM prices c JOIN tanks k ON k.product_id = c.product_id
                WHERE k.station_id = s.id AND (c.station_id IS NULL OR c.station_id = s.id)
                  AND c.cancelled_at IS NULL)) AS "station set up",
          (SELECT min(created_at) FROM devices) AS "first phone registered",
          (SELECT min(opened_at) FROM shifts) AS "first shift opened",
          (SELECT min(closed_at) FROM shift_closings) AS "first shift closed"
        FROM tenants t WHERE t.id = ${tenantId}`);
      const row = rows[0];
      if (!row) return null;
      return Object.fromEntries(
        FIRST_STEPS.map((step) => [step, row[step] ? new Date(row[step]) : null]),
      ) as Record<FirstStep, Date | null>;
    });
  }
}

/** Told twice after a lost answer, it has the same id, so that PostHog can count it once. */
function eventId(anonymousId: string, step: FirstStep): string {
  const hex = createHash('sha256').update(`${anonymousId}:${step}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function event(anonymousId: string, step: FirstStep, at: Date, signedUpAt: Date) {
  return {
    uuid: eventId(anonymousId, step),
    event: step,
    distinct_id: anonymousId,
    timestamp: at.toISOString(),
    properties: {
      // ONB-08: the median of this on "first shift closed" is the figure asked for; the target is under 120.
      minutes_since_sign_up: Math.max(
        0,
        Math.round((at.getTime() - signedUpAt.getTime()) / MINUTE),
      ),
      environment: process.env.APP_ENVIRONMENT ?? 'local',
      // No profile of anybody, and no place worked out from our server's own address.
      $process_person_profile: false,
      $geoip_disable: true,
    },
  };
}

async function capture(batch: ReturnType<typeof event>[]): Promise<void> {
  const url = (process.env.POSTHOG_URL || DEFAULT_URL).replace(/\/+$/, '');
  const response = await fetch(`${url}/batch/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ api_key: process.env.POSTHOG_KEY, batch }),
    signal: AbortSignal.timeout(10_000),
  });
  await response.arrayBuffer();
  if (!response.ok) throw new Error(`PostHog answered ${response.status}`);
}
