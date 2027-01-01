// node infra/dokploy/make-env.mjs staging|production [file]
// Fills a template with new random secrets (docs/STAGING.md). Writes .env.<environment> beside it, which git ignores,
// and never prints a secret. What only a person can know stays as <ask …>.
import { createECDH, generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import process from 'node:process';

const [name, target = join(import.meta.dirname, `.env.${name}`)] = process.argv.slice(2);
if (name !== 'staging' && name !== 'production') {
  console.error('Say which one: node infra/dokploy/make-env.mjs staging (or production)');
  process.exit(1);
}
if (existsSync(target)) {
  console.error(`${target} is there already. Its keys may be in use, so it is left as it is.`);
  process.exit(1);
}

const push = createECDH('prime256v1');
push.generateKeys();
// The public point is 65 bytes. The private number loses its leading zeros, and web push wants all 32 bytes.
const privateKey = Buffer.concat([Buffer.alloc(32), push.getPrivateKey()]).subarray(-32);
const made = {
  // Hex, so that it can stand in an address without escaping.
  'new password': () => randomBytes(32).toString('hex'),
  'new encryption key': () => randomBytes(32).toString('base64'),
  'new sync key': () =>
    generateKeyPairSync('ed25519')
      .privateKey.export({ format: 'der', type: 'pkcs8' })
      .toString('base64url'),
  'new push public key': () => push.getPublicKey().toString('base64url'),
  'new push private key': () => privateKey.toString('base64url'),
};
const filled = readFileSync(join(import.meta.dirname, `${name}.env.example`), 'utf8').replace(
  /^([A-Z0-9_]+=)<(new [^>]*)>$/gm,
  (_, start, kind) => start + made[kind](),
);
writeFileSync(target, filled, { mode: 0o600, flag: 'wx' });
console.log(`Written: ${relative(process.cwd(), target)}\nStill to fill in by hand:`);
for (const [, variable, what] of filled.matchAll(/^([A-Z0-9_]+)=<ask ([^>]*)>$/gm))
  console.log(`- ${variable}: ${what}`);
