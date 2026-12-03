/**
 * npm run setup-env [-- --group=dev|production] [--rotate-session-secrets]
 * npm run setup-env:plaid-production   (or :plaid-sandbox to switch back)
 * npm run setup-env:shares             (Tiingo prices and the SEC contact, production only)
 *
 * Interactive, local-only setup of the app's Vercel environment variables. Run it yourself in a
 * terminal: it asks for passwords and keys with hidden typing and sends each value to
 * `vercel env add` on stdin, never as a command-line argument and never to the screen (except the
 * one-time, opt-in display of new encryption keys for your password manager).
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import bcrypt from 'bcryptjs';
import {
  assertSafeArgs,
  checkGeneratedConsistency,
  existingAcross,
  generateKey,
  mongoHost,
  parseEnvList,
  parsePlaidSwitch,
  planVariables,
  plaidSwitchVariables,
  targetsFor,
  SHARES_VARIABLES,
  validateContactEmail,
  validatePassword,
  validateTiingoKey,
  validatePublicUrl,
  type Group,
  type PlaidEnvName,
  type PlanItem,
} from './setupEnvPlan.js';
import { askHidden, ask, confirm, required, say } from './prompt.js';

/** Run the Vercel CLI. Arguments are plain tokens only; any value goes through stdin. */
function vercel(args: string[], input?: string): Promise<{ code: number; stdout: string }> {
  assertSafeArgs(args);
  return new Promise((resolve, reject) => {
    const child = spawn('vercel', args, {
      shell: process.platform === 'win32',
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => (stdout += chunk));
    child.on('error', reject);
    // If the CLI exits before reading stdin, the write fails with EPIPE; the exit code reports it.
    child.stdin.on('error', () => undefined);
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout });
    });
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
  });
}

async function promptValue(item: PlanItem, group: Group): Promise<string | null> {
  switch (item.name) {
    case 'HOUSEHOLD_USERNAME':
      return required(() => ask('Household username (you type this to sign in): '));
    case 'HOUSEHOLD_PASSWORD_HASH': {
      for (;;) {
        const pw = await askHidden('Household password (hidden): ');
        const problem = validatePassword(pw);
        if (problem) {
          say(problem);
          continue;
        }
        if ((await askHidden('Type it again: ')) !== pw) {
          say("Those didn't match. Try again.");
          continue;
        }
        say('Hashing (bcrypt, cost 12)…');
        return bcrypt.hash(pw, 12);
      }
    }
    case 'MONGODB_URI': {
      for (;;) {
        const uri = await askHidden(`Atlas connection string for finance-${group} (hidden): `);
        const host = mongoHost(uri);
        if (!host) {
          say('That is not a mongodb:// or mongodb+srv:// connection string.');
          continue;
        }
        if (await confirm(`Cluster host is ${host}. Is that the finance-${group} cluster?`))
          return uri;
      }
    }
    case 'PLAID_CLIENT_ID':
      return required(() => askHidden('Plaid client_id (hidden): '));
    case 'PLAID_SECRET':
      return required(() => askHidden('Plaid Sandbox secret (hidden): '));
    case 'PUBLIC_BASE_URL': {
      for (;;) {
        const url = await ask(
          'Public URL, e.g. https://your-app.vercel.app (blank uses Vercel’s production domain): ',
        );
        if (!url) return null;
        const problem = validatePublicUrl(url);
        if (!problem) return url;
        say(problem);
      }
    }
    default:
      throw new Error(`No prompt for ${item.name}`);
  }
}

/**
 * Switch the Vercel Production environment between Plaid Sandbox and Plaid Production. Writes
 * only PLAID_SECRET and PLAID_ENV, only to production; dev and previews stay on Sandbox.
 */
async function switchPlaid(env: PlaidEnvName): Promise<void> {
  const label = env === 'production' ? 'Production (real banks)' : 'Sandbox (test banks)';
  say(`\nSwitch the live app to Plaid ${label}. Dev and previews stay on Sandbox.`);
  if (env === 'production') {
    say('\nBefore you go on:');
    say('  - You checked a backup with npm run restore:check.');
    say('  - Every Sandbox test bank is removed (More > Banks). One left behind can still be');
    say('    removed later, but it will show a sync error until you do.');
    say('  - Your Plaid team is on the Trial plan and you have NOT submitted a Production');
    say('    application (that can end the Trial).');
    say('  - The Trial allows a fixed number of bank connections (see the Dashboard home page),');
    say('    and removing one does not give its slot back. If a bank needs attention, use');
    say('    Reconnect, never remove and link again.');
  } else {
    say('Banks linked under Production stop syncing until you switch back.');
  }

  const listed = await vercel(['env', 'ls', '--json']);
  if (listed.code !== 0)
    throw new Error('`vercel env ls` failed. Are you logged in (`vercel login`)?');
  const existing =
    parseEnvList(JSON.parse(listed.stdout) as unknown).get('production') ?? new Set();
  if (!existing.has('PLAID_CLIENT_ID')) {
    say('\nPLAID_CLIENT_ID is not set in production. Run npm run setup-env first.');
    process.exitCode = 1;
    return;
  }

  const which = env === 'production' ? 'Production' : 'Sandbox';
  say(`\nFrom the Plaid Dashboard (Developers > Keys), copy the ${which} secret.`);
  say('The client_id is the same for both, so it stays as it is.');
  const secret = await required(() => askHidden(`Plaid ${which} secret (hidden): `));

  if ((await ask(`\nType ${env} to switch the live app to Plaid ${which}: `)) !== env) {
    say('Cancelled. Nothing was written.');
    return;
  }
  for (const item of plaidSwitchVariables(env)) {
    const value = item.value ?? secret;
    const addArgs = ['env', 'add', item.name, '-e', 'production', '--yes', '--sensitive'];
    if (existing.has(item.name)) addArgs.push('--force');
    const result = await vercel(addArgs, value);
    if (result.code !== 0) {
      throw new Error(
        `Failed to set ${item.name} in production. Run the same command again; until then ` +
          'Plaid refuses the mismatched keys, so nothing reaches the wrong environment.',
      );
    }
    say(`  set ${item.name} in production`);
  }
  say('\nDone. The switch takes effect when production is redeployed (ask Claude, or push).');
}

/** Set up Shares: the Tiingo token (hidden typing) and the contact the SEC asks for. */
async function setupShares(): Promise<void> {
  say('\nShares: prices from Tiingo (free Starter plan) and earnings from the SEC.');
  say('Both are written to production only.');
  const listed = await vercel(['env', 'ls', '--json']);
  if (listed.code !== 0)
    throw new Error('`vercel env ls` failed. Are you logged in (`vercel login`)?');
  const existing =
    parseEnvList(JSON.parse(listed.stdout) as unknown).get('production') ?? new Set();

  const values = new Map<string, string>();
  for (;;) {
    const key = (await askHidden('Tiingo API token (hidden): ')).trim();
    const problem = validateTiingoKey(key);
    if (!problem) {
      values.set('TIINGO_API_KEY', key);
      break;
    }
    say(problem);
  }
  for (;;) {
    const email = (
      await ask('Contact email the SEC receives with each request (shown nowhere else): ')
    ).trim();
    const problem = validateContactEmail(email);
    if (!problem) {
      values.set('SEC_CONTACT_EMAIL', email);
      break;
    }
    say(problem);
  }
  if (!(await confirm('Write TIINGO_API_KEY and SEC_CONTACT_EMAIL to production?'))) {
    say('Cancelled. Nothing was written.');
    return;
  }
  for (const v of SHARES_VARIABLES) {
    const addArgs = ['env', 'add', v.name, '-e', 'production', '--yes'];
    addArgs.push(v.sensitive ? '--sensitive' : '--no-sensitive');
    if (existing.has(v.name)) addArgs.push('--force');
    const result = await vercel(addArgs, values.get(v.name));
    if (result.code !== 0) throw new Error(`Failed to set ${v.name} in production. Run it again.`);
    say(`  set ${v.name} in production`);
  }
  say('\nDone. It takes effect when production is redeployed (ask Claude, or push).');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const groupArg = args.find((a) => a.startsWith('--group='))?.split('=')[1];
  const rotateSessionSecrets = args.includes('--rotate-session-secrets');

  if (!existsSync('.vercel/project.json')) {
    say('This folder is not linked to a Vercel project yet. Run `vercel link` first.');
    process.exitCode = 1;
    return;
  }

  if (args.includes('--shares')) {
    await setupShares();
    return;
  }

  const plaidSwitch = parsePlaidSwitch(args);
  if (plaidSwitch !== null) {
    if (typeof plaidSwitch === 'object') {
      say(plaidSwitch.error);
      process.exitCode = 1;
      return;
    }
    await switchPlaid(plaidSwitch);
    return;
  }

  const group: Group =
    groupArg === 'dev' || groupArg === 'production'
      ? groupArg
      : (await ask('Set up which environment? Type dev or production: ')) === 'production'
        ? 'production'
        : 'dev';
  const targets = targetsFor(group);
  const environments = targets.map((t) => t.environment);
  say(`\nConfiguring ${group}: ${environments.join(' + ')}`);

  const listed = await vercel(['env', 'ls', '--json']);
  if (listed.code !== 0)
    throw new Error('`vercel env ls` failed. Are you logged in (`vercel login`)?');
  const lists = parseEnvList(JSON.parse(listed.stdout) as unknown);

  const split = checkGeneratedConsistency(lists, environments);
  if (split.length > 0) {
    say(`Stopping: ${split.join(', ')} exist in only some of ${environments.join(' + ')}.`);
    say('Fix that in the Vercel dashboard first so dev and preview share the same keys.');
    process.exitCode = 1;
    return;
  }

  // A name counts as existing if it is set in any target; --force is decided per target below.
  const existing = existingAcross(lists, environments);
  const plan = planVariables(existing, group, { rotateSessionSecrets });

  const values = new Map<string, string>();
  for (const item of plan) {
    if (item.action === 'keep') continue;
    if (item.action === 'ask' && !(await confirm(`${item.name} is already set. Replace it?`))) {
      continue;
    }
    if (item.source === 'generated') values.set(item.name, generateKey());
    else if (item.source === 'fixed' && item.value !== undefined) values.set(item.name, item.value);
    else {
      const value = await promptValue(item, group);
      if (value) values.set(item.name, value);
    }
  }

  if (values.size === 0) {
    say('Nothing to change.');
    return;
  }
  say(`\nWill write: ${[...values.keys()].join(', ')}`);
  say(`To: ${environments.join(' + ')}`);
  if (!(await confirm('Go ahead?'))) {
    say('Cancelled. Nothing was written.');
    return;
  }

  // Save new encryption keys BEFORE writing anything: once stored as sensitive they can't be read
  // back, and a failed write later must not leave keys nobody has a copy of.
  const newKeys = (['DATA_KEY_V1', 'ID_HMAC_KEY'] as const).filter((k) => values.has(k));
  if (newKeys.length > 0) {
    say(
      '\nNew encryption keys will be created. Without them, the database and backups cannot be read.',
    );
    if (group === 'production')
      say('Vercel stores them as sensitive; they cannot be read back later.');
    if (await confirm('Show them now so you can save them in your password manager?')) {
      for (const k of newKeys) say(`${k}=${values.get(k) ?? ''}`);
      say('Clear your terminal after saving them.');
    }
    if (!(await confirm('Continue and write them to Vercel?'))) {
      say('Cancelled. Nothing was written.');
      return;
    }
  }

  // Plan order puts the encryption keys first.
  for (const [name, value] of values) {
    for (const target of targets) {
      const addArgs = ['env', 'add', name, '-e', target.environment, '--yes'];
      addArgs.push(target.sensitive ? '--sensitive' : '--no-sensitive');
      if (lists.get(target.environment)?.has(name)) addArgs.push('--force');
      const result = await vercel(addArgs, value);
      if (result.code !== 0) {
        throw new Error(
          `Failed to set ${name} in ${target.environment}. Variables before it were written; ` +
            'fix the problem and run the script again (it keeps what is already set).',
        );
      }
      say(`  set ${name} in ${target.environment}`);
    }
  }
  say('\nDone. Redeploy for the new values to take effect.');
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Setup failed.'}\n`);
  process.exitCode = 1;
});
