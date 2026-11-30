#!/usr/bin/env node
// Regenerates site/data/manifest.json and site/data/sections.json from the
// .ts files in site/data/translations and tools/sections.config.json.
//
//   node tools/build-manifest.mjs --repo wf-group/wfview --ref main --sha <commit> --date <iso> \
//       --source-dir <wfview checkout at that commit>
//
// Upstream fields that are not given are kept from the existing manifest.
// --source-dir is needed to (re)compute page splits such as Settings.qml's pages;
// without it the previous split is kept.

import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTs, stats, detectPluralCount, isObsolete } from '../site/lib/tsfile.js';
import { pluralInfo } from '../site/lib/plural.js';
import { findPages, listSections, makeSectionResolver } from '../site/lib/sections.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'site', 'data');
const tsDir = join(dataDir, 'translations');
const manifestPath = join(dataDir, 'manifest.json');

const args = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  if (!argv[i].startsWith('--') || argv[i + 1] === undefined) {
    console.error(`Bad argument: ${argv[i]}`);
    process.exit(2);
  }
  args[argv[i].slice(2)] = argv[i + 1];
}

const previous = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
const upstream = {
  repo: args.repo ?? previous.upstream?.repo ?? 'wf-group/wfview',
  ref: args.ref ?? previous.upstream?.ref ?? 'main',
  sha: args.sha ?? previous.upstream?.sha ?? '',
  date: args.date ?? previous.upstream?.date ?? '',
};

const files = readdirSync(tsDir)
  .filter((f) => /^wfview_.+\.ts$/.test(f))
  .sort()
  .map((file) => {
    const doc = parseTs(readFileSync(join(tsDir, file), 'utf8'));
    const code = file.match(/^wfview_(.+)\.ts$/)[1];
    return {
      file,
      code,
      language: doc.language,
      ...stats(doc),
      pluralForms: pluralInfo(code, detectPluralCount(doc)).count,
    };
  });

if (!files.length) {
  console.error(`No wfview_*.ts files found in ${tsDir}`);
  process.exit(1);
}

writeFileSync(manifestPath, JSON.stringify({ upstream, files }, null, 2) + '\n');
console.log(`Wrote ${manifestPath}: ${files.length} files, upstream ${upstream.repo}@${upstream.sha.slice(0, 9)}`);

/* ---- sections.json ---- */

const config = JSON.parse(readFileSync(join(root, 'tools', 'sections.config.json'), 'utf8'));
const sectionsPath = join(dataDir, 'sections.json');
const prevSections = existsSync(sectionsPath) ? JSON.parse(readFileSync(sectionsPath, 'utf8')) : null;

const def = {
  sections: config.sections.map((s) => {
    const out = { id: s.id, title: s.title, contexts: s.contexts };
    if (!s.splitFile) return out;
    Object.assign(out, { baseTitle: s.baseTitle ?? 'General', splitFile: s.splitFile });
    const src = args['source-dir'] && join(args['source-dir'], s.splitFile);
    if (src && existsSync(src)) {
      out.pages = findPages(readFileSync(src, 'utf8'), s.pageMarker);
      if (!out.pages.length) console.warn(`warning: no page markers found in ${s.splitFile}; "${s.id}" will not be split`);
    } else {
      out.pages = prevSections?.sections.find((p) => p.id === s.id && p.splitFile === s.splitFile)?.pages ?? [];
      console.warn(`note: ${s.splitFile} not available (pass --source-dir); ${out.pages.length ? 'keeping previous' : 'no'} page split for "${s.id}"`);
    }
    return out;
  }),
  fallback: config.fallback,
};

const ids = listSections(def).map((s) => s.id);
const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
if (dupes.length) {
  console.error(`Duplicate section ids: ${dupes.join(', ')}`);
  process.exit(1);
}
writeFileSync(sectionsPath, JSON.stringify(def, null, 2) + '\n');

// Report section sizes, using the file with the most active strings.
const sample = files.reduce((a, b) => (b.total > a.total ? b : a));
const doc = parseTs(readFileSync(join(tsDir, sample.file), 'utf8'));
const resolve = makeSectionResolver(def);
const counts = new Map(ids.map((id) => [id, 0]));
const unmapped = new Set();
const mapped = new Set(def.sections.flatMap((s) => s.contexts));
for (const m of doc.messages) {
  if (isObsolete(m)) continue;
  counts.set(resolve(m), counts.get(resolve(m)) + 1);
  if (!mapped.has(m.context)) unmapped.add(m.context);
}
console.log(`Wrote ${sectionsPath}: strings per section (${sample.file}):`);
for (const s of listSections(def)) console.log(`  ${String(counts.get(s.id)).padStart(4)}  ${s.id}  (${s.title})`);
if (unmapped.size) {
  console.warn(`warning: contexts not in tools/sections.config.json, placed in "${def.fallback.id}": ${[...unmapped].join(', ')}`);
}
