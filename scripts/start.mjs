import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import dotenv from 'dotenv';

const mode = process.argv[2];
const production = mode === 'production';
const env = process.env;
if (!existsSync('.env')) {
  try {
    writeFileSync('.env', 'JWT_SECRET=' + randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}
dotenv.config({ quiet: true });
env.JWT_SECRET ||= randomBytes(32).toString('hex');
env.API_PORT ||= production ? env.PORT || '3001' : env.PORT === '3001' ? '3002' : '3001';

let postgres;
let child;
let signal;
let postgresStarted = false;
const stop = value => {
  signal = value;
  child?.kill(value);
};
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' ' + args.join(' ') + ' failed');
}

async function startDatabase() {
  if (env.DATABASE_URL) return;
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const directory = resolve(env.HYPERFORCE_PG_DIR || '.hyperforce');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const passwordFile = join(directory, 'postgres-password');
  try {
    writeFileSync(passwordFile, randomBytes(24).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const password = readFileSync(passwordFile, 'utf8');
  const databaseDir = join(directory, 'postgres');
  const port = Number(env.HYPERFORCE_PG_PORT || 55432);
  postgres = new EmbeddedPostgres({
    databaseDir, port, user: 'hyperforce', password, persistent: true,
    postgresFlags: ['-h', '127.0.0.1'],
    onLog: () => {},
  });
  if (!existsSync(join(databaseDir, 'PG_VERSION'))) await postgres.initialise();
  if (signal) return;
  await postgres.start();
  postgresStarted = true;
  env.DATABASE_URL = 'postgresql://hyperforce:' + password + '@127.0.0.1:' + port + '/postgres';
  console.log('Started local PostgreSQL on port ' + port);
}

try {
  await startDatabase();
  if (!signal) {
    run('npx', ['--no-install', 'prisma', 'generate']);
    run('npx', ['--no-install', 'prisma', 'migrate', 'deploy']);
    if (production && !existsSync('dist/index.html')) run('npm', ['run', 'build']);
    if (!signal) {
      const args = production
        ? ['server/index.js']
        : ['node_modules/concurrently/dist/bin/concurrently.js', '-k', 'node server/index.js', 'vite'];
      child = spawn(process.execPath, args, { stdio: 'inherit', env });
      const code = await new Promise((resolveExit, reject) => {
        child.once('error', reject);
        child.once('exit', resolveExit);
      });
      if (!signal) process.exitCode = code ?? 1;
    }
  }
} catch (error) {
  console.error('HyperForce startup failed:', error.message);
  process.exitCode = 1;
} finally {
  if (postgresStarted) await postgres.stop();
}
