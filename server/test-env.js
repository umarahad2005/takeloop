// Imported FIRST by test files whose server modules read or write TakeLoop's config and data folder. npm test
// (scripts/test.mjs) already points TAKELOOP_DATA_DIR / TAKELOOP_BASE_DIR at .test-tmp; a test file run on its own
// (`node --test server/x.test.js`) gets the same folders here, so it never writes the install's own data/config.json.
// Side effects only, no imports of server modules: it must run before any of them load.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.TAKELOOP_DATA_DIR ||= path.join(root, '.test-tmp', 'data');
process.env.TAKELOOP_BASE_DIR ||= path.join(root, '.test-tmp', 'base');
process.env.TAKELOOP_UPDATES ||= 'off';   // a test hub never fetches git (server/updates.js)
try { fs.mkdirSync(process.env.TAKELOOP_BASE_DIR, { recursive: true }); } catch { }
