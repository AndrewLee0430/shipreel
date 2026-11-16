import { loadConfig } from '@shipreel/config';

import { openPostgres } from './client.js';
import { seedDev } from './seed.js';

// `pnpm db:migrate` and `pnpm db:seed` (root scripts): apply the SQL migrations to DATABASE_URL (the docker compose
// Postgres locally), and insert the W1 dev workspace and member. Both are safe to run again.

const USAGE = `Usage: pnpm db:migrate   apply every migration not applied yet to DATABASE_URL
       pnpm db:seed      insert the dev workspace and member (W1; idempotent)`;

const [command] = process.argv.slice(2);
if (command !== 'migrate' && command !== 'seed') {
  console.error(USAGE);
  process.exit(2);
}
const { database } = loadConfig(['database']);
const handle = openPostgres(database.url);
try {
  if (command === 'migrate') {
    await handle.migrate();
    console.log('Migrations applied.');
  } else {
    await seedDev(handle.db);
    console.log('Dev workspace and member are in place.');
  }
} finally {
  await handle.close();
}
