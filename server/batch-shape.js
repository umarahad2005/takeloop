// Is this folder a batch (server/batch.js)? One test shared by the scan, the batch list and batch lookups, so a user's
// film that merely keeps a file called batch.json is never taken for one: batch.json must parse as a batch ({ v, rows: [] })
// and the batch's template copy (_template/) must be next to it. Answers are cached by batch.json's size and time.
import fs from 'node:fs';
import path from 'node:path';

export const BATCH_FILE = 'batch.json', TEMPLATE_DIR = '_template';
const seen = new Map();   // batch.json path → { key, ok }

// inner: the folder's entry names when the caller has read them already (the scan)
export function isBatchDir(dir, inner = null) {
  if (inner && (!inner.includes(BATCH_FILE) || !inner.includes(TEMPLATE_DIR))) return false;
  const f = path.join(dir, BATCH_FILE);
  let st; try { st = fs.statSync(f); if (!st.isFile() || !fs.statSync(path.join(dir, TEMPLATE_DIR)).isDirectory()) return false; } catch { return false; }
  const key = `${st.size}:${st.mtimeMs}`, hit = seen.get(f);
  if (hit && hit.key === key) return hit.ok;
  let ok = false;
  try { const b = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); ok = !!b && typeof b === 'object' && Number.isInteger(b.v) && Array.isArray(b.rows); } catch { }
  if (seen.size > 500) seen.clear();
  seen.set(f, { key, ok });
  return ok;
}
