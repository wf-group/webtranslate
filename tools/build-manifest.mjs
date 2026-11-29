#!/usr/bin/env node
// Regenerates site/data/manifest.json from the .ts files in site/data/translations.
//
//   node tools/build-manifest.mjs --repo wf-group/wfview --ref main --sha <commit> --date <iso>
//
// Upstream fields that are not given are kept from the existing manifest.

import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTs, stats, detectPluralCount } from '../site/lib/tsfile.js';
import { pluralInfo } from '../site/lib/plural.js';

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
