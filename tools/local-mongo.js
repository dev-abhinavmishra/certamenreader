// Make sure the local MongoDB (the certamen-mongo Docker container) is up,
// starting Docker Desktop and the container if they aren't.

import { MongoClient } from 'mongodb';
import { spawnSync } from 'child_process';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

export const LOCAL_MONGO = process.env.LOCAL_MONGO_URI || 'mongodb://127.0.0.1:27017';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const dockerUp = () => spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;

async function reachable () {
  const client = new MongoClient(LOCAL_MONGO, { serverSelectionTimeoutMS: 2000 });
  try {
    await client.connect();
    await client.db('admin').command({ ping: 1 });
    return true;
  } catch {
    return false;
  } finally {
    await client.close().catch(() => {});
  }
}

export async function ensureLocalMongo () {
  if (await reachable()) return;
  const host = new URL(LOCAL_MONGO.replace(/^mongodb(\+srv)?:/, 'http:')).hostname;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
    throw new Error(`The local database at ${host} isn't reachable.`);
  }
  if (!dockerUp()) {
    console.log('Starting Docker…');
    spawnSync('open', ['-a', 'Docker'], { stdio: 'ignore' });
    for (let i = 0; i < 60 && !dockerUp(); i++) await sleep(2000);
    if (!dockerUp()) throw new Error('Docker did not start. Open Docker Desktop, then run this again.');
  }
  console.log('Starting the local database…');
  spawnSync('npm', ['run', '--silent', 'db:local'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 30; i++) {
    if (await reachable()) return;
    await sleep(1000);
  }
  throw new Error('The local database did not start (npm run db:local).');
}
