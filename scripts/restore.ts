/**
 * npm run restore:check <backup file>   (verify only; writes nothing)
 * npm run restore <backup file>         (restore into an empty database)
 *
 * Use the restore:check script rather than `npm run restore -- <file> --check`: in PowerShell, the
 * npm wrapper swallows the `--`, so npm keeps `--check` for itself and the script would run a real
 * restore (which still asks for a connection string and refuses a database with data).
 *
 * Restores an encrypted backup (downloaded from More > Your data) into an EMPTY MongoDB database,
 * then reads every record back and decrypts it again. With --check, it only verifies the file and
 * the keys and writes nothing: a quick restore drill.
 *
 * Run it yourself in a terminal. Keys and the connection string come from the environment if set
 * (DATA_KEY_V1.., ID_HMAC_KEY, MONGODB_URI, MONGODB_DB); otherwise it asks for each with hidden
 * typing. Nothing secret is printed.
 */
import { readFile } from 'node:fs/promises';
import { BackupError, parseBackup, restoreRecords, verifyRecords } from '../api/_lib/backup.js';
import { loadKeyring } from '../api/_lib/crypto.js';
import { closeDb, getDb, MongoBackend } from '../api/_lib/mongoBackend.js';
import { ask, askHidden, required, say } from './prompt.js';
import { describeCounts, keyVersions, parseRestoreArgs } from './restorePlan.js';
import { mongoHost } from './setupEnvPlan.js';

/** The environment value, or a hidden prompt for it. */
async function secret(name: string): Promise<string> {
  const value = process.env[name];
  if (value) {
    say(`Using ${name} from the environment.`);
    return value;
  }
  return required(() => askHidden(`${name} (hidden): `));
}

/** MONGODB_DB if set and not blank, otherwise asked for (default "finance"). */
async function databaseName(): Promise<string> {
  const fromEnv = process.env['MONGODB_DB']?.trim();
  if (fromEnv) return fromEnv;
  const typed = await ask('Database name [finance]: ');
  return typed === '' ? 'finance' : typed;
}

async function main(): Promise<number> {
  const args = parseRestoreArgs(process.argv.slice(2));
  if ('error' in args) {
    say(args.error);
    return 2;
  }

  const backup = parseBackup(await readFile(args.file, 'utf8'));
  say(`Backup made ${backup.createdAt}: ${describeCounts(backup.manifest.counts)}.`);
  say('The checksum matches, so the file is complete and unchanged.');

  const env: Record<string, string> = {};
  for (const k of [1, ...keyVersions(backup.records).filter((v) => v !== 1)]) {
    env[`DATA_KEY_V${String(k)}`] = await secret(`DATA_KEY_V${String(k)}`);
  }
  env['ID_HMAC_KEY'] = await secret('ID_HMAC_KEY');
  const ring = loadKeyring(env);
  verifyRecords(backup.records, ring);
  say('Every record decrypts with these keys and is a valid record.');

  if (args.checkOnly) {
    say('Check only: nothing was written.');
    return 0;
  }

  const uri = await secret('MONGODB_URI');
  const host = mongoHost(uri);
  if (!host) {
    say('That is not a mongodb:// or mongodb+srv:// connection string.');
    return 1;
  }
  const dbName = await databaseName();
  say(`This restores into database "${dbName}" on ${host}. It must be empty.`);
  if ((await ask(`Type ${dbName} to continue: `)) !== dbName) {
    say('Cancelled: nothing was written.');
    return 1;
  }

  try {
    const db = await getDb(uri, dbName);
    const counts = await restoreRecords(new MongoBackend(db), backup.records, ring).catch(
      (error: unknown) => {
        if (!(error instanceof BackupError && error.message.includes('already has data'))) {
          say('If any records were written, drop that database in Atlas before trying again.');
        }
        throw error;
      },
    );
    say(`Restored and read back: ${describeCounts(counts)}. Every record decrypts.`);
    say(
      'Point MONGODB_URI and MONGODB_DB in Vercel at this database (npm run setup-env), keeping the same DATA_KEY and ID_HMAC_KEY values.',
    );
    return 0;
  } finally {
    await closeDb();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof BackupError) {
      say(error.message);
    } else if (error instanceof Error) {
      // Names only: a driver message could include parts of the connection string.
      say(
        `Restore failed (${error.name}). Nothing secret was printed; check the values and retry.`,
      );
      if (error.name === 'MongoServerSelectionError') {
        say('Could not reach the database: check the connection string and Atlas network access.');
      } else if (/must be 32 bytes|is not set/.test(error.message)) {
        say(error.message);
      }
    } else {
      say('Restore failed.');
    }
    process.exitCode = 1;
  },
);
