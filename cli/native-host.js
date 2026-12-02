import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { endianness } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const logDir = fileURLToPath(new URL('../.cache/', import.meta.url));
const logPath = fileURLToPath(new URL('../.cache/native-server.log', import.meta.url));
const littleEndian = endianness() === 'LE';

async function readRequest() {
  let data = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    data = Buffer.concat([data, chunk]);
    if (data.length < 4) continue;
    const length = littleEndian ? data.readUInt32LE() : data.readUInt32BE();
    if (length > 1024) throw new Error('Invalid startup request');
    if (data.length >= length + 4) return JSON.parse(data.subarray(4, length + 4));
  }
  throw new Error('Missing startup request');
}

async function healthy() {
  try {
    const response = await fetch('http://127.0.0.1:8787/health', { signal: AbortSignal.timeout(400) });
    const data = response.ok ? await response.json() : null;
    return data?.ok === true && typeof data.llm?.provider === 'string';
  } catch { return false; }
}

async function startServer() {
  if (await healthy()) return;
  mkdirSync(logDir, { recursive: true });
  const log = openSync(logPath, 'a', 0o600);
  let child;
  try {
    child = spawn(process.execPath, ['cli/server.js', '--port', '8787'], {
      cwd: root, detached: true, stdio: ['ignore', log, log],
    });
  } finally { closeSync(log); }
  let failure;
  child.on('error', error => { failure = error; });
  child.unref();
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    if (await healthy()) return;
    if (failure) throw failure;
    await delay(200);
  }
  throw new Error('TrueTrip did not start on port 8787. See .cache/native-server.log in the TrueTrip folder.');
}

let reply;
try {
  const request = await readRequest();
  if (request?.type !== 'start') throw new Error('Unsupported startup request');
  await startServer();
  reply = { ok: true };
} catch (error) {
  reply = { ok: false, error: error.message };
}
const body = Buffer.from(JSON.stringify(reply));
const header = Buffer.alloc(4);
if (littleEndian) header.writeUInt32LE(body.length); else header.writeUInt32BE(body.length);
process.stdout.write(Buffer.concat([header, body]));
