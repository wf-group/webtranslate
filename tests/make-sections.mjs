// Test helper for test_merge.py: writes section files exactly as the web page does.
// stdin: { ts, file, base, outDir, changes: { key: { forms, unfinished, comment } } }
// Writes one wfview_<code>_<section>.ts per section touched by `changes`, plus
// expected.ts (the full file with all changes applied), and prints the section ids.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTs, serializeTs, serializeSubset, isObsolete } from '../site/lib/tsfile.js';
import { makeSectionResolver } from '../site/lib/sections.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const spec = JSON.parse(readFileSync(0, 'utf8'));
const doc = parseTs(readFileSync(spec.ts, 'utf8'));
const sectionOf = makeSectionResolver(JSON.parse(readFileSync(join(root, 'site/data/sections.json'), 'utf8')));
const changes = new Map(Object.entries(spec.changes));
const code = spec.file.match(/^wfview_(.+)\.ts$/)[1];

const ids = [...new Set(doc.messages.filter((m) => changes.has(m.key)).map(sectionOf))];
for (const id of ids) {
  const text = serializeSubset(doc, (m) => !isObsolete(m) && sectionOf(m) === id, changes,
    { file: spec.file, section: id, base: spec.base });
  writeFileSync(join(spec.outDir, `wfview_${code}_${id}.ts`), text);
}
writeFileSync(join(spec.outDir, 'expected.ts'), serializeTs(doc, changes));
console.log(JSON.stringify(ids));
