import {
  FAKE_SECRET_KEY,
  FAKE_WEBHOOK_SECRET,
  FakePaystack,
  type NextCharge,
} from '../test/support/fake-paystack.js';

// Local only: a Paystack that moves no money. docs/PAYSTACK-TESTING.md says how to use it.
const fake = await new FakePaystack().start(Number(process.env.FAKE_PAYSTACK_PORT ?? 4099));
fake.webhookUrl = `http://127.0.0.1:${process.env.API_PORT ?? 4000}/billing/paystack/webhook`;
console.log(`Fake Paystack on ${fake.url}. In .env:
PAYSTACK_URL=${fake.url}
PAYSTACK_SECRET_KEY=${FAKE_SECRET_KEY}
PAYSTACK_WEBHOOK_SECRETS=${FAKE_WEBHOOK_SECRET}
Type success, failed, processing, lost_after, lost_before or wrong_amount for what the next saved-card charges do.`);
process.stdin.on('data', (line) => {
  fake.nextCharge = String(line).trim() as NextCharge;
  console.log(`Saved-card charges now: ${fake.nextCharge}`);
});
