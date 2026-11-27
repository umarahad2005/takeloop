// Runs the HyperFrames CLI with its telemetry off on every platform (an "X=1 cmd" prefix does not work in npm scripts
// on Windows):  node hf.mjs hyperframes@<version> <command> [args...]   (package.json "lint" / "preview")
import { spawnSync } from 'node:child_process';

const [pkg, ...args] = process.argv.slice(2);
if (!pkg) { console.error('usage: node hf.mjs hyperframes@<version> <command> [args...]'); process.exit(2); }
const env = { ...process.env, HYPERFRAMES_NO_TELEMETRY: '1', DO_NOT_TRACK: '1' };
const r = spawnSync('npx', ['--yes', pkg, ...args], { stdio: 'inherit', env, shell: process.platform === 'win32' });
if (r.error) { console.error(r.error.message); process.exit(1); }
process.exit(r.status ?? 1);
