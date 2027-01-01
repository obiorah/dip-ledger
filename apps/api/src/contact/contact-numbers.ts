import { BadRequestException, ConflictException } from '@nestjs/common';
import { eq, marketingAnswers, users, type TenantTx } from '@dip-ledger/db';
import { MARKETING_WORDING, readPhone } from '@dip-ledger/domain';
import type { MarketingAnswerInput } from '@dip-ledger/contracts';

export interface Numbers {
  phone: string | null;
  whatsapp: string | null;
}

/** ONB-01: the two numbers in the form they are stored in, or a 400 that names the field. Never logged. */
export function readNumbers(
  typed: { phone?: string | null; whatsapp?: string | null },
  { phoneNeeded }: { phoneNeeded: boolean },
): Numbers {
  const issues: { path: string; message: string }[] = [];
  const read = (path: keyof Numbers, needed: boolean, name: string) => {
    const value = typed[path]?.trim();
    const number = value ? readPhone(value) : null;
    if (!number && (value || needed))
      issues.push({
        path,
        message: `Enter ${name}, for example 0803 123 4567. A number of another country starts with +.`,
      });
    return number;
  };
  const numbers = {
    phone: read('phone', phoneNeeded, 'the phone number for calls'),
    whatsapp: read('whatsapp', false, 'the WhatsApp number'),
  };
  if (issues.length > 0) throw new BadRequestException({ message: 'Invalid request', issues });
  return numbers;
}

/** PLT-08: someone who already has an account keeps their own numbers; only what is missing or unread is filled in. */
export async function fillNumbers(tx: TenantTx, userId: string, given: Numbers): Promise<void> {
  const [now] = await tx
    .select({ phone: users.phone, whatsapp: users.whatsapp })
    .from(users)
    .where(eq(users.id, userId));
  const keep = (stored: string | null | undefined) => (stored && readPhone(stored) ? stored : null);
  await tx
    .update(users)
    .set({
      phone: keep(now?.phone) ?? given.phone ?? now?.phone ?? null,
      whatsapp: keep(now?.whatsapp) ?? given.whatsapp,
    })
    .where(eq(users.id, userId));
}

/** NFR-08: what is kept is what the person read, so an answer to other words is not taken. */
export function assertWording(answer: MarketingAnswerInput): void {
  if (answer.wording !== MARKETING_WORDING)
    throw new ConflictException({
      code: 'WORDING_CHANGED',
      message: 'The words beside the box have changed. Load the page again.',
    });
}

export const recordMarketing = (tx: TenantTx, userId: string, answer: MarketingAnswerInput) =>
  tx.insert(marketingAnswers).values({ userId, ...answer });
