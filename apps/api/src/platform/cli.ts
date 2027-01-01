// ADM-01: pnpm platform:admin add <email> "<name>" | reset <email> | remove <email>
// ADR 0032: pnpm platform:admin reseal-keys
import { addAdmin, removeAdmin, resetAdmin } from './admin-accounts.js';
import { keysDatabaseFromEnv, resealKeys } from '../providers/provider-keys.js';
import { consoleDatabaseFromEnv } from './console-database.js';

const [command, email, name] = process.argv.slice(2);
const database = consoleDatabaseFromEnv();
if (!database) {
  console.error('DATABASE_CONSOLE_URL is not set. Add it to .env (see .env.example).');
  process.exit(1);
}
const handOver = (password: string) =>
  console.log(
    `Password for ${email}: ${password}\nIt is shown this once. Sign in to the console with it, set up a code app and change it.`,
  );
try {
  if (command === 'add' && email?.includes('@') && name)
    handOver(await addAdmin(database, { email, name }));
  else if (command === 'reset' && email) handOver(await resetAdmin(database, email));
  else if (command === 'remove' && email) {
    await removeAdmin(database, email);
    console.log(`${email} can no longer use the console.`);
  } else if (command === 'reseal-keys') {
    const keys = keysDatabaseFromEnv();
    if (!keys) throw new Error('DATABASE_KEYS_URL is not set. Add it to .env (see .env.example).');
    console.log(`${await resealKeys(keys).finally(() => keys.close())} secrets written again.`);
  } else {
    console.error(
      'Usage: pnpm platform:admin add <email> "<name>" | reset <email> | remove <email> | reseal-keys',
    );
    process.exitCode = 1;
  }
} catch (error) {
  const cause = (error as { cause?: { code?: string } }).cause;
  console.error(
    cause?.code === '23505' ? `${email} is a platform admin already.` : (error as Error).message,
  );
  process.exitCode = 1;
} finally {
  await database.close();
}
