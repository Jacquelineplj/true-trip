import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [id] = process.argv.slice(2);
if (process.platform !== 'darwin' || !/^[a-p]{32}$/.test(id ?? '')) {
  console.error('On macOS, copy the TrueTrip ID from chrome://extensions and run npm run setup:booking -- EXTENSION_ID');
  process.exit(1);
}

const name = 'com.truetrip.launcher';
const dir = join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts');
const launcher = join(dir, name + '.sh');
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const script = fileURLToPath(new URL('./native-host.js', import.meta.url));
mkdirSync(dir, { recursive: true });
writeFileSync(launcher, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, { mode: 0o700 });
writeFileSync(join(dir, name + '.json'), JSON.stringify({
  name,
  description: 'Start the local TrueTrip server on demand',
  path: launcher,
  type: 'stdio',
  allowed_origins: [`chrome-extension://${id}/`],
}, null, 2) + '\n', { mode: 0o600 });
console.log('TrueTrip launcher registered. Reload TrueTrip at chrome://extensions and refresh Booking.com.');
