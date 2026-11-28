// One-time codemod VideoHub → TakeLoop, kept in the repo so the rename can be checked and re-run. Idempotent: a second
// run changes nothing.
//   node scripts/rebrand.mjs --dry-run | --apply
// Order matters ("hub_" is a substring of "videohub_"):
//   1. VIDEOHUB_  → TAKELOOP_            (environment variables, {{VIDEOHUB_DIR}} placeholders)
//   2. videohub / VideoHub / Videohub / VIDEOHUB → takeloop / TakeLoop / TakeLoop / TAKELOOP
//   3. the agent tools, one exact name at a time: hub_wait → tl_wait …, and "hub_*" → "tl_*" (HUB_DIR and other
//      identifiers stay)
//   4. the default port 7788 → 7810 (not in lockfiles: integrity hashes may hold those digits)
//   5. paths: skill/videohub → skill/takeloop, examples/hello-film/videohub-project.json → takeloop-project.json (git mv)
// Never touched: page-contract names (VH_SCENES, vh2d, vhaudio, __vhRaw, vhtweaks), the names of retired upstream helper
// binaries (VideoHubAgent.exe), the upstream credit URL, the files in SKIP, any line holding "rebrand:keep" and any block
// between "rebrand:keep-start" and "rebrand:keep-end" (README credit and migration notes).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dry = process.argv.includes('--dry-run');

// files that describe or implement the compatibility with VideoHub, or credit it
// (the skill and the global rule name a VideoHub film's .videohub folder as a trigger, on a YAML line that cannot carry
// a rebrand:keep marker)
export const SKIP = new Set(['LICENSE', 'docs/takeloop/PLAN.md', 'scripts/rebrand.mjs', 'server/compat.js', 'server/compat.test.js', 'skill/takeloop/SKILL.md', 'claude/global-rule.md']);
const TEXT = /\.(m?js|json|md|html|css|svg|sh|ps1|cmd|txt|toml|yml|yaml)$|(^|\/)(\.gitignore|LICENSE)$/i;
const LOCKFILE = /(^|\/)package-lock\.json$/;
export const TOOLS = ['register_version', 'note_update', 'workspace', 'cleanup', 'project', 'finish', 'render', 'notes', 'plan', 'live', 'wait', 'ask', 'job'];
const PROTECT = [/VideoHubAgent/gi, /TensaikunYT\/Videohub/g];

export function rebrandText(text, { lockfile = false } = {}) {
  const lines = text.split('\n');
  let keep = false;
  return lines.map(line => {
    if (/rebrand:keep-start/.test(line)) { keep = true; return line; }
    if (/rebrand:keep-end/.test(line)) { keep = false; return line; }
    if (keep || /rebrand:keep/.test(line)) return line;
    const saved = [];
    let s = line;
    for (const re of PROTECT) s = s.replace(re, m => { saved.push(m); return `\u0000${saved.length - 1}\u0000`; });
    s = s.replace(/VIDEOHUB_/g, 'TAKELOOP_')
      .replace(/videohub/g, 'takeloop').replace(/VideoHub/g, 'TakeLoop').replace(/Videohub/g, 'TakeLoop').replace(/VIDEOHUB/g, 'TAKELOOP');
    for (const t of TOOLS) s = s.replace(new RegExp(`(?<![A-Za-z0-9])hub_${t}(?![A-Za-z0-9_])`, 'g'), 'tl_' + t);
    s = s.replace(/(?<![A-Za-z0-9])hub_\*/g, 'tl_*');   // "the hub_* tools" (hub_thumb* named removed tools: kept)
    if (!lockfile) s = s.replace(/(?<![0-9])7788(?![0-9])/g, '7810');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => saved[+i]);
  }).join('\n');
}

const MOVES = [['skill/videohub', 'skill/takeloop'], ['examples/hello-film/videohub-project.json', 'examples/hello-film/takeloop-project.json']];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // refuse anything but --dry-run / --apply: an unknown flag such as --help must never rewrite the repo
  const flags = process.argv.slice(2);
  if (!flags.length || flags.some(a => a !== '--dry-run' && a !== '--apply') || (dry && flags.includes('--apply'))) {
    console.error('Usage: node scripts/rebrand.mjs --dry-run   (show what would change)\n       node scripts/rebrand.mjs --apply     (rewrite files)');
    process.exit(2);
  }
  const git =(...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' });
  for (const [from, to] of MOVES) {
    if (!fs.existsSync(path.join(root, from))) continue;
    console.log(`${dry ? 'would move' : 'move'} ${from} → ${to}`);
    if (!dry) git('mv', from, to);
  }
  const files = git('ls-files', '-z').split('\0').filter(f => f && TEXT.test(f) && !SKIP.has(f) && fs.existsSync(path.join(root, f)));
  let changed = 0;
  for (const f of files) {
    const file = path.join(root, f), before = fs.readFileSync(file, 'utf8');
    if (before.includes('\u0000')) continue;   // not text
    const after = rebrandText(before, { lockfile: LOCKFILE.test(f) });
    if (after === before) continue;
    changed++;
    console.log(`${dry ? 'would change' : 'changed'} ${f}`);
    if (!dry) fs.writeFileSync(file, after);
  }
  console.log(`${changed} file(s) ${dry ? 'would change' : 'changed'}`);
}
