// Addresses TakeLoop may fetch on the user's behalf (a batch's CSV link, a row's image link) or let a film page load:
// the public internet only, never this computer, the local network or a reserved range. A host name is also looked up
// (resolvesPrivate) before TakeLoop fetches it, and before a link is accepted as a field value; that is best effort:
// the name can resolve differently a moment later.
import net from 'node:net';

// a host as a URL gives it (hostname): names that only exist inside a network, literal private / reserved IPv4
// addresses, and every IPv6 literal (rarely a CSV or image host, often a way around the checks)
export function privateHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!h || h === 'localhost' || /\.(localhost|local|internal|lan|home|corp|intranet|private|arpa)$/.test(h) || !h.includes('.') && !h.includes(':')) return true;
  if (h.includes(':')) return true;   // an IPv6 literal
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  return privateV4(+m[1], +m[2], +m[3]);
}
function privateV4(a, b, c) {
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
    || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
}
// an IPv6 address as its 8 groups (numbers), whatever the spelling: "::", leading zeros, a dotted IPv4 tail, a %zone.
// null: not an IPv6 address.
export function v6Groups(addr) {
  let a = String(addr || '').toLowerCase().replace(/%.*$/, '');
  if (net.isIP(a) !== 6) return null;
  const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (tail) a = a.slice(0, tail.index) + ((+tail[1] << 8) | +tail[2]).toString(16) + ':' + ((+tail[3] << 8) | +tail[4]).toString(16);
  const [head, rest] = a.includes('::') ? a.split('::') : [a, null];
  const h = head ? head.split(':') : [], r = rest ? rest.split(':') : [];
  const groups = rest === null ? h : [...h, ...Array(8 - h.length - r.length).fill('0'), ...r];
  return groups.length === 8 ? groups.map(g => parseInt(g || '0', 16)) : null;
}
// an address a name resolved to (IPv4 or IPv6). IPv6 forms that carry an IPv4 address (::a.b.c.d, ::ffff:a.b.c.d in
// any spelling, 6to4 2002:aabb:ccdd::, NAT64 64:ff9b::) are judged by that address; any other address starting with a
// zero group is refused.
export function privateIp(addr) {
  const a = String(addr || '').toLowerCase();
  const kind = net.isIP(a.replace(/%.*$/, ''));
  if (kind === 4) { const [x, y, z] = a.split('.').map(Number); return privateV4(x, y, z); }
  if (kind !== 6) return true;
  const g = v6Groups(a); if (!g) return true;
  const v4 = (hi, lo) => privateV4(hi >> 8, hi & 255, lo >> 8);
  if (g.slice(0, 5).every(x => x === 0) && (g[5] === 0 || g[5] === 0xffff)) return v4(g[6], g[7]);   // ::a.b.c.d, ::ffff:a.b.c.d (also :: and ::1)
  if (g[0] === 0) return true;
  if (g[0] === 0x2002) return v4(g[1], g[2]);   // 6to4
  if (g[0] === 0x64 && g[1] === 0xff9b) return true;   // NAT64
  return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00 || (g[0] === 0x2001 && g[1] === 0xdb8);
}
// does the name resolve to this computer or the local network? true / false; null when it cannot be looked up within
// timeoutMs (the fetch then fails on its own). lookup: dns.promises.lookup or a stand-in (tests).
export async function resolvesPrivate(host, lookup, { timeoutMs = 4000 } = {}) {
  const h = String(host || '').replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!lookup || net.isIP(h)) return false;   // literals are judged by privateHost
  let timer = null;
  const late = new Promise(res => { timer = setTimeout(() => res(undefined), timeoutMs); });   // kept referenced (cleared below): a lookup that never answers must not let the event loop end first
  let list; try { list = await Promise.race([lookup(h, { all: true, verbatim: true }), late]); } catch { return null; } finally { clearTimeout(timer); }
  if (list === undefined) return null;
  list = Array.isArray(list) ? list : [list];
  return list.some(x => privateIp(x?.address ?? x));
}
// a Windows network path (\\server\share\x, //server/share/x): never read, never copied (it would send this computer's
// sign-in to that server)
export const isUncPath = v => typeof v === 'string' && /^[\\/]{2}/.test(v.trim());
