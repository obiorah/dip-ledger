// Prints a new SYNC_JWT_PRIVATE_KEY (DEV-02, ADR 0003): an Ed25519 private key, PKCS#8 DER in
// base64url. Put the output in the environment's settings; never commit it.
import { generateKeyPairSync } from 'node:crypto';
import { stdout } from 'node:process';

const { privateKey } = generateKeyPairSync('ed25519');
stdout.write(`${privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')}\n`);
