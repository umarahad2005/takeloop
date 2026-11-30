// Licences and safe downloads shared by every online source of free media: sounds (server/sound-sources.js, D1) and
// pictures / clips (server/assets.js, D4). One table and one set of rules, so a sound and a picture under the same
// licence are treated the same way:
//   - CC0 / Public Domain Mark: allowed, no credit needed;
//   - CC BY / BY-SA: allowed with an attribution record (CREDITS.md lists it);
//   - NC and ND licences (and a licence text TakeLoop does not recognise): only when the "non-commercial project"
//     switch is on (a film is a derivative work, so ND counts as not allowed);
//   - the stock licences of Pexels and Pixabay (STOCK_LICENCES): free for commercial use, no credit required, kept
//     apart from LICENCES because they are not Openverse licence codes (an Openverse "any" search never sends them).
// Downloads: https only, no credentials, never a local name or address (every redirect hop is resolved and checked
// first), a byte cap that never trusts Content-Length, a type check and a magic-byte check of the first bytes.
import net from 'node:net';
import dns from 'node:dns';

export const USER_AGENT = 'TakeLoop/0.1 (open-source local video review tool)';

// ---------- licences
// Openverse licence codes → what they allow. commercial: may be used in a commercial film; attribution: credit needed
export const LICENCES = {
  cc0: { label: 'CC0', commercial: true, attribution: false, url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  pdm: { label: 'Public Domain Mark', commercial: true, attribution: false, url: 'https://creativecommons.org/publicdomain/mark/1.0/' },
  by: { label: 'CC BY', commercial: true, attribution: true },
  'by-sa': { label: 'CC BY-SA', commercial: true, attribution: true },
  'by-nc': { label: 'CC BY-NC', commercial: false, attribution: true },
  'by-nd': { label: 'CC BY-ND', commercial: true, attribution: true, noDerivatives: true },
  'by-nc-sa': { label: 'CC BY-NC-SA', commercial: false, attribution: true },
  'by-nc-nd': { label: 'CC BY-NC-ND', commercial: false, attribution: true, noDerivatives: true },
  'sampling+': { label: 'Sampling+', commercial: false, attribution: true },
  'nc-sampling+': { label: 'NC Sampling+', commercial: false, attribution: true },
};
// stock sites with their own licence (an API key of the user's own): free for commercial use, credit appreciated, not required
export const STOCK_LICENCES = {
  pexels: { label: 'Pexels License', commercial: true, attribution: false, url: 'https://www.pexels.com/license/' },
  pixabay: { label: 'Pixabay Content License', commercial: true, attribution: false, url: 'https://pixabay.com/service/license-summary/' },
};
export const licenceInfo = code => LICENCES[String(code || '').toLowerCase()] || STOCK_LICENCES[String(code || '').toLowerCase()] || null;
// may a film use it? NC and ND (a film is a derivative work) need the non-commercial switch
export const licenceAllowed = (code, nonCommercial = false) => { const l = licenceInfo(code); if (!l) return false; return nonCommercial || (l.commercial && !l.noDerivatives); };
// the user's own media: no licence written down (a local folder without one, the user's own files, the ready-made effects)
export const OWN_LICENCES = ['own', 'local', 'made-here'];
// may media with this (normalised) licence be used now? No licence = the user's own; a licence text TakeLoop does not
// recognise is allowed only in a non-commercial project (it could be an NC or ND licence written another way)
export function licenceUsable(code, nonCommercial = false) {
  if (!code || OWN_LICENCES.includes(code)) return true;
  if (licenceInfo(code)) return licenceAllowed(code, nonCommercial);
  return !!nonCommercial;
}
// a licence as people write it ("CC BY-NC 4.0", "Attribution-NonCommercial", "CC0 1.0", "by-sa") → { code, version }:
// code is a LICENCES key when recognised, else the cleaned text (licenceUsable then treats it as unknown)
export function normLicence(v) {
  const raw = String(v ?? '').trim();
  if (!raw) return { code: null, version: null };
  let s = raw.toLowerCase().replace(/[_‐-―]+/g, '-').replace(/\s+/g, ' ').trim();
  if (LICENCES[s] || STOCK_LICENCES[s] || OWN_LICENCES.includes(s)) return { code: s, version: null };
  const unknown = () => ({ code: clean(raw, 40).toLowerCase(), version: null });
  let version = null;
  s = s.replace(/\b(international|unported|generic)\b/g, '').replace(/[()]/g, ' ').replace(/^[-\s]+|[-\s]+$/g, '');
  const vm = /(?:^|[\s-])v?(\d(?:\.\d)?)$/.exec(s);
  if (vm) { version = vm[1]; s = s.slice(0, vm.index).trim(); }
  s = s.replace(/^creative ?commons\b/, '').replace(/licen[cs]e/g, '').replace(/^[-\s]+|[-\s]+$/g, '');
  const flat = s.replace(/[\s-]+/g, '');
  if (/^(cc)?(0|zero)$/.test(flat) || /^(public ?domain ?dedication|cc ?zero)$/.test(s)) return { code: 'cc0', version };
  if (/^(pdm|pd|public ?domain( ?mark)?)$/.test(s)) return { code: 'pdm', version: null };
  s = s.replace(/^cc\b[-\s]*/, '');
  if (LICENCES[s]) return { code: s, version };
  // the long names: attribution, non-commercial, no derivatives, share-alike (any order, any separator)
  const t = ' ' + s.replace(/[\s,/+&-]+/g, ' ') + ' ';
  const has = re => re.test(t), parts = [];
  if (has(/ (by|attribution) /)) parts.push('by');
  if (has(/ (nc|noncommercial|non ?commercial) /)) parts.push('nc');
  if (has(/ (nd|noderivatives|noderivs|no ?derivatives|no ?derivs|no ?derivative ?works) /)) parts.push('nd');
  else if (has(/ (sa|sharealike|share ?alike) /)) parts.push('sa');
  const left = t.replace(/ (by|attribution|nc|noncommercial|non|commercial|nd|noderivatives|noderivs|no|derivatives|derivs|derivative|works|sa|sharealike|share|alike|cc) /g, ' ').replace(/ (by|attribution|nc|noncommercial|non|commercial|nd|noderivatives|noderivs|no|derivatives|derivs|derivative|works|sa|sharealike|share|alike|cc) /g, ' ').trim();
  if (parts[0] === 'by' && !left && LICENCES[parts.join('-')]) return { code: parts.join('-'), version };
  return unknown();
}
// the licence filter asked for (cc0 | pd | by | any) → Openverse's license parameter
export function licenceParam(license = 'cc0', nonCommercial = false) {
  const want = String(license || 'cc0').toLowerCase();
  const sets = { cc0: ['cc0'], pd: ['cc0', 'pdm'], by: ['cc0', 'pdm', 'by', 'by-sa'], any: Object.keys(LICENCES) };
  const list = (sets[want] || [want]).filter(c => LICENCES[c] && licenceAllowed(c, nonCommercial));
  return list.length ? list : ['cc0'];
}
// the licence's label with its version ("CC BY 4.0"; CC0 and the stock licences carry none)
export function licenceLabel(code, version = null) {
  const l = licenceInfo(code);
  if (!l) return code || null;
  return l.label + (version && LICENCES[code] && !['cc0', 'pdm'].includes(code) ? ' ' + version : '');
}
// the credit line for a record (CC's recommended TASL: title, author, source, licence)
export function attributionText(r) {
  const l = licenceInfo(r.licence);
  if (!l && OWN_LICENCES.includes(r.licence)) return null;
  const lic = l ? licenceLabel(r.licence, r.licenceVersion) : (r.licence || 'licence unknown');
  return `"${r.title || 'Untitled'}" by ${r.creator || 'unknown'}${r.provider ? ` (${r.provider})` : ''}, ${lic}${r.url ? ' – ' + r.url : ''}`;
}

// ---------- text and links from online sources
// text from an online source is data: control and bidi characters removed, one line, cut short
export const clean = (v, n = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// a link shown with an item (landing page, creator, licence): http(s) and not a local name
export const okUrl = u => { try { const x = new URL(String(u)); return ['http:', 'https:'].includes(x.protocol) && !privateHost(x.hostname) ? x.href : null; } catch { return null; } };
// a file TakeLoop downloads: https only, no credentials, never a local name or address (each redirect hop is checked
// again and its host resolved first: hostSafe)
export const okDownloadUrl = u => { try { const x = new URL(String(u)); return x.protocol === 'https:' && !x.username && !x.password && !privateHost(x.hostname) ? x.href : null; } catch { return null; } };
// addresses a download must never reach: this computer, the local network, link-local, CGNAT, documentation, multicast /
// reserved, and the IPv6 forms that carry an IPv4 address (mapped, compatible, NAT64, 6to4, Teredo)
// two lists: a BlockList also matches an IPv4 address against IPv4-mapped IPv6 rules, so ::ffff:0:0/96 would block all of IPv4
const BLOCKED4 = new net.BlockList(), BLOCKED6 = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) BLOCKED4.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) BLOCKED6.addSubnet(a, n, 'ipv6');
export function blockedIp(addr) {
  const a = String(addr || '').replace(/^\[|\]$/g, '').replace(/%.*$/, ''), fam = net.isIP(a);
  if (!fam) return true;
  try { return fam === 4 ? BLOCKED4.check(a, 'ipv4') : BLOCKED6.check(a, 'ipv6'); } catch { return true; }
}
// a download never goes to this computer or the local network (a crafted result must not reach the hub or a router)
export function privateHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.home.arpa')) return true;
  if (net.isIP(h)) return blockedIp(h);
  if (/^[\d.]+$/.test(h) || /^0x/i.test(h)) return true;   // numeric forms that are not a plain address: refused, not guessed
  return false;
}
// the host of a download hop resolved before it is asked: every address must be public (a DNS name that points at
// this computer or the local network is refused). The request itself resolves again, so a name that changes its
// answer between the two lookups is not fully excluded; the https-only rule and the magic-byte check still apply.
export async function hostSafe(host, lookup = (h, o) => dns.promises.lookup(h, o)) {
  const h = String(host || '').replace(/^\[|\]$/g, '');
  if (privateHost(h)) return false;
  if (net.isIP(h)) return !blockedIp(h);
  let addrs; try { addrs = await lookup(h, { all: true, verbatim: true }); } catch { return false; }
  const list = (Array.isArray(addrs) ? addrs : [addrs]).map(a => (typeof a === 'string' ? a : a?.address)).filter(Boolean);
  return list.length > 0 && list.every(a => !blockedIp(a));
}

// ---------- downloads
// a response body read with a running byte count: past `max` the request is aborted (a body with no or a false
// Content-Length never fills memory). what: the words of the error ("sound file", "picture")
export async function readCapped(r, max, ac = null, what = 'sound file') {
  const big = () => Object.assign(new Error(`The ${what} is larger than ${Math.round(max / 1048576)} MB`), { code: 413 });
  const reader = r.body?.getReader?.();
  if (!reader) { const b = Buffer.from(await r.arrayBuffer()); if (b.length > max) throw big(); return b; }
  const parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { try { ac?.abort(); } catch { } try { await reader.cancel(); } catch { } throw big(); }
    parts.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return Buffer.concat(parts, n);
}
// one file from the internet into memory, safely: one timer for the whole download (headers and body); redirects
// followed by hand (at most 5), each hop https, without credentials and its host resolved to public addresses before it
// is asked; the Content-Type must pass typeOk, the size stays under max, the first bytes must pass magic.
// → Buffer. what names the file in errors ("sound file", "picture").
export async function safeDownload(url, { fetch: fetchFn = globalThis.fetch, lookup, max, timeoutMs = 120000, typeOk = () => true, magic = () => true, what = 'file', headers = {} } = {}) {
  const first = okDownloadUrl(url);
  if (!first) throw Object.assign(new Error(`This ${what} has no downloadable https address`), { code: 400 });
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), timeoutMs);
  let buf;
  try {
    let r, at = first;
    for (let hop = 0; ; hop++) {
      if (!(await hostSafe(new URL(at).hostname, lookup))) throw Object.assign(new Error('The download points to a local or unusable address: refused'), { code: 400 });
      r = await fetchFn(at, { headers: { 'User-Agent': USER_AGENT, ...headers }, redirect: 'manual', signal: ac.signal });
      if (!(r.status >= 300 && r.status < 400)) break;
      const next = r.headers?.get?.('location');
      let abs = null; try { abs = next ? new URL(next, at).href : null; } catch { }
      try { await r.body?.cancel?.(); } catch { }
      if (!abs || !okDownloadUrl(abs)) throw Object.assign(new Error('The download was redirected to a local or unusable address: refused'), { code: 400 });
      if (hop >= 5) throw Object.assign(new Error('Too many redirects'), { code: 502 });
      at = abs;
    }
    // the file host's answer with its name: a refusal (401 / 403 / 429) or a missing file (404 / 410) is the host's, not
    // TakeLoop's, and another result usually comes from another file
    if (!r.ok) { let host = ''; try { host = new URL(at).hostname; } catch { }
      throw Object.assign(new Error(`The file host ${host || 'of this result'} answered ${r.status}${[401, 403, 429].includes(r.status) ? ' (it refused the download)' : [404, 410].includes(r.status) ? ' (the file is not there)' : ''}: nothing was saved; try another result`), { code: 502, status: r.status, host }); }
    const type = String(r.headers?.get?.('content-type') || '').toLowerCase().split(';')[0].trim();
    if (type && !typeOk(type)) throw Object.assign(new Error(`The download is not a ${what} (${clean(type, 40)})`), { code: 415 });
    const len = +r.headers?.get?.('content-length') || 0;
    if (len > max) throw Object.assign(new Error(`The ${what} is larger than ${Math.round(max / 1048576)} MB`), { code: 413 });
    buf = await readCapped(r, max, ac, what);
  } finally { clearTimeout(timer); }
  if (buf.length < 64) throw Object.assign(new Error('The download is empty'), { code: 502 });
  if (!magic(buf)) throw Object.assign(new Error(`The download is not a ${what} (no ${what} signature)`), { code: 415 });
  return buf;
}
// the first bytes of a picture TakeLoop accepts from the internet: PNG, JPEG, GIF, WebP. (SVG is never downloaded: it can
// carry script.)
export function imageMagic(b) {
  if (!b || b.length < 12) return false;
  const s = (i, t) => b.toString('latin1', i, i + t.length) === t;
  return (b[0] === 0x89 && s(1, 'PNG')) || (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || s(0, 'GIF8') || (s(0, 'RIFF') && s(8, 'WEBP'));
}
// a video clip: MP4 / MOV (ftyp) or WebM (EBML)
export function videoMagic(b) {
  if (!b || b.length < 12) return false;
  return b.toString('latin1', 4, 8) === 'ftyp' || (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3);
}
