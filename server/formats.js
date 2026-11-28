// Formats (G1): one film, several frame shapes (9:16 reel, 1:1 square, 16:9 wide ...). docs/PROJECT-CONTRACT.md "Formats".
// .takeloop/project.json "formats": [{ id, w, h, label? }, ...]; absent = one format, the film's own size. The first entry
// is the default format: its renders keep the plain names (<base>_vN.mp4, render/chunks) and its versions carry no
// "format" field. Every other format renders to <base>_<id>_vN.mp4 from render/chunks_<id>/ and its versions say
// "format":"<id>". The page reads window.__format = { id, w, h } (set before the film's scripts run); a HyperFrames film's
// root composition also gets data-width / data-height of the format.
// Pure helpers only (no hub state): the HyperFrames render template imports this file from the TakeLoop folder.

// ids: lower case, digits and '-', no '_' (it separates the id in file names). Ids the scan or the base-name strippers
// already read as something else are refused: chunks_prev* / chunks_v<digit> are old chunk folders, _web / _preview /
// _final / _1080p ... are stripped from video names.
const ID_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
// An id must also leave a render named <base>_<id>_v1.mp4 a plain film: scan.js roleOf reads web / preview / draft /
// taslak / onizleme anywhere in a name as another role, and CLIP_NAME reads test / clip / qa / probe / bench / debug as
// a clip (both copied here; this file stays free of hub imports).
const RESERVED = /^(prev.*|v\d.*|web.*|final|master|hq|hd|4k|1080p|2160p|\d+fps|16x9|9x16|all|default)$/;
const OTHER_ROLE = /preview|draft|taslak|onizleme|\u00f6nizleme|-web\b/;
const CLIP_WORD = /(^|-)(test|clip|qa|probe|bench|debug)(-|\d|$)/;
export const validFormatId = id => typeof id === 'string' && ID_RE.test(id) && !RESERVED.test(id) && !OTHER_ROLE.test(id) && !CLIP_WORD.test(id);

const dim = v => { const n = Math.round(+v); return Number.isFinite(n) && n >= 16 && n <= 8192 ? n : null; };

// the formats of a project.json (meta); bad entries and repeated ids are dropped. Returns [] when the film has none.
export function parseFormats(meta) {
  const list = Array.isArray(meta?.formats) ? meta.formats : [];
  const out = [], seen = new Set();
  for (const f of list) {
    if (!f || typeof f !== 'object') continue;
    const id = String(f.id ?? '').trim().toLowerCase(), w = dim(f.w), h = dim(f.h);
    if (!validFormatId(id) || !w || !h || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, w, h, ...(typeof f.label === 'string' && f.label.trim() ? { label: f.label.trim().slice(0, 40) } : {}) });
  }
  return out;
}
// what is wrong with a formats value (tl_project set): [] when it is fine
export function formatProblems(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) return ['formats must be a list of { id, w, h, label? }'];
  const errs = [], seen = new Set();
  list.forEach((f, i) => {
    const id = String(f?.id ?? '');
    if (!validFormatId(id)) errs.push(`formats[${i}].id "${id}": lower-case letters, digits and "-" only (no "_"), not a reserved word (web, preview, draft, final, test, clip, v1 ...)`);
    if (!dim(f?.w) || !dim(f?.h)) errs.push(`formats[${i}]: w and h must be whole pixels (16-8192)`);
    if (seen.has(id)) errs.push(`formats[${i}].id "${id}" is repeated`);
    seen.add(id);
  });
  return errs;
}
export const formatLabel = f => f ? (f.label || aspectLabel(f.w, f.h)) : '';
export function aspectLabel(w, h) {
  const g = (a, b) => b ? g(b, a % b) : a, d = g(w, h) || 1;
  const known = { '9:16': '9:16', '16:9': '16:9', '1:1': '1:1', '4:5': '4:5', '5:4': '5:4', '4:3': '4:3', '3:4': '3:4', '21:9': '21:9' };
  const r = `${w / d}:${h / d}`;
  return known[r] || `${w}×${h}`;
}

export const defaultFormat = formats => formats[0] || null;
export const isDefaultFormat = (formats, id) => !id || !formats.length || formats[0].id === id;
// the format a request names (id), else the default; null when the film has no formats. An unknown id throws (400).
export function pickFormat(formats, id) {
  if (!formats.length) { if (id) throw Object.assign(new Error(`This film has no formats (set "formats" in its settings: tl_project({set:{formats:[...]}})).`), { code: 400 }); return null; }
  if (!id) return formats[0];
  const f = formats.find(x => x.id === String(id).toLowerCase());
  if (!f) throw Object.assign(new Error(`Unknown format "${id}". This film has: ${formats.map(x => x.id).join(', ')}.`), { code: 400 });
  return f;
}
// the id stored with a version / note: null for the default format (absent = default)
export const storedFormat = (formats, id) => (!id || isDefaultFormat(formats, id)) ? null : String(id);
// does a stored format (null = default) belong to format id (null = default)?
export const sameFormat = (formats, a, b) => (storedFormat(formats, a) || null) === (storedFormat(formats, b) || null);

// file and folder names
export const chunkDirName = (formats, id) => isDefaultFormat(formats, id) ? 'chunks' : `chunks_${id}`;
export const formatSuffix = (formats, id) => isDefaultFormat(formats, id) ? '' : `_${id}`;
// the format a video name says (…_<id>_v3.mp4, …_<id>_preview_v3.mp4, …_<id>.mp4), else null
export function formatOfName(formats, name) {
  const b = String(name || '').replace(/\.[^.]+$/, '').toLowerCase();
  for (const f of formats.slice(1)) if (new RegExp(`[_\\- ]${f.id}(?:[_\\- ](?:preview[_\\- ])?v\\d+|[_\\- ]preview)?$`).test(b)) return f.id;
  return null;
}
// the format of a film's video (null = the default format). A video registered in versions.json has the format its entry
// records (no "format" = the default, even when the name ends in a format id: a film named brand-square); only an
// unregistered file is read from its name. entry: its versions.json entry, or undefined when it has none.
export function videoFormat(formats, entry, name) {
  if (formats.length < 2) return null;
  return storedFormat(formats, entry ? (entry.format || null) : formatOfName(formats, name));
}
// a base name without a trailing format id (film_reel → film)
export function stripFormat(formats, base) {
  for (const f of formats) { const re = new RegExp(`[_\\- ]${f.id}$`, 'i'); if (re.test(base)) return base.replace(re, ''); }
  return base;
}

// the environment a render script gets for a format: FORMAT, VW, VH, and CHUNKS (the chunk folder, relative to the film)
export function formatEnv(formats, f) {
  if (!f) return {};
  return { FORMAT: f.id, VW: String(f.w), VH: String(f.h), CHUNKS: 'render/' + chunkDirName(formats, f.id) };
}

// The page's HTML for a format: window.__format set in an inline script at the very start of <head> (before GSAP, the
// HyperFrames runtime and the film's own scripts), and for a HyperFrames film the root composition's data-width /
// data-height replaced by the format's. `f` must come from parseFormats (only numbers and a checked id reach the page).
export function formatHtml(html, f, { hyperframes = false } = {}) {
  html = String(html ?? '');
  if (!f) return html;
  const val = JSON.stringify({ id: String(f.id), w: +f.w, h: +f.h }).replace(/</g, '\\u003c');
  const tag = `<script data-takeloop="format">window.__format=${val};</script>`;
  const hm = html.match(/<head\b[^>]*>/i);
  if (hm) html = html.slice(0, hm.index + hm[0].length) + tag + html.slice(hm.index + hm[0].length);
  else { const m = html.match(/<html\b[^>]*>/i); html = m ? html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length) : tag + html; }
  if (hyperframes) {
    // the first element carrying data-composition-id is the root composition (hyperframes.js rootTag reads the same)
    html = html.replace(/<([a-z][\w-]*)(\s[^>]*?\bdata-composition-id\s*=[^>]*)>/i, (m, name, attrs) => {
      let a = attrs;
      const set = (k, v) => { const re = new RegExp(`(\\s${k}\\s*=\\s*)(["'])[^"']*\\2`, 'i'); a = re.test(a) ? a.replace(re, `$1"${v}"`) : a + ` ${k}="${v}"`; };
      set('data-width', +f.w); set('data-height', +f.h);
      return `<${name}${a}>`;
    });
  }
  return html;
}
