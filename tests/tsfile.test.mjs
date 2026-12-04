import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTs, serializeTs, serializeSubset, escapeXml, unescapeXml, isObsolete, stats } from '../site/lib/tsfile.js';
import { makeSectionResolver, listSections } from '../site/lib/sections.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsDir = join(root, 'site', 'data', 'translations');
const files = readdirSync(tsDir).filter((f) => f.endsWith('.ts')).sort();

test('translation files are present', () => {
  assert.ok(files.length > 0, `no .ts files in ${tsDir}`);
});

for (const file of files) {
  const text = readFileSync(join(tsDir, file), 'utf8');

  test(`${file}: unchanged export is byte-identical`, () => {
    assert.equal(serializeTs(parseTs(text), new Map()), text);
  });

  test(`${file}: rewriting every message reproduces lupdate output exactly`, () => {
    const doc = parseTs(text);
    const all = new Map(doc.messages.map((m) => [m.key, { forms: m.forms, type: m.type, comment: m.translatorcomment ?? '' }]));
    const out = serializeTs(doc, all);
    if (out !== text) {
      let i = 0;
      while (out[i] === text[i]) i++;
      assert.fail(`first difference at offset ${i}:\n  file:   ${JSON.stringify(text.slice(i - 60, i + 40))}\n  output: ${JSON.stringify(out.slice(i - 60, i + 40))}`);
    }
  });
}

const sample = files.find((f) => f === 'wfview_de.ts') ?? files[0];
const sampleText = readFileSync(join(tsDir, sample), 'utf8');

test('editing one string changes only that message, and re-parses to the same value', () => {
  const doc = parseTs(sampleText);
  // Prefer an unfinished message, but a fully translated file has none.
  const active = doc.messages.filter((m) => !m.numerus && !isObsolete(m));
  const target = active.find((m) => m.type === 'unfinished') ?? active[0];
  assert.ok(target, `${sample} has no active singular messages`);
  const value = `Tab\tquote" apos' <tag> & amp\nnew line nbsp　ideographic`;
  const out = serializeTs(doc, new Map([[target.key, { forms: [value], unfinished: false, comment: '' }]]));

  const re = parseTs(out);
  const got = re.messages.find((m) => m.key === target.key);
  assert.deepEqual(got.forms, [value]);
  assert.equal(got.type, '');
  assert.equal(re.messages.length, doc.messages.length);

  // Everything outside the edited block is untouched.
  assert.equal(out.slice(0, target.start), sampleText.slice(0, target.start));
  assert.equal(out.slice(out.length - (sampleText.length - target.end)), sampleText.slice(target.end));
});

test('translator comments are inserted, replaced and removed', () => {
  const doc = parseTs(sampleText);
  const m = doc.messages.find((x) => !isObsolete(x) && x.translatorcomment === null && !x.numerus);
  const base = { forms: m.forms, type: m.type };

  const added = serializeTs(doc, new Map([[m.key, { ...base, comment: 'unsure about <this> & that' }]]));
  const doc2 = parseTs(added);
  const m2 = doc2.messages.find((x) => x.key === m.key);
  assert.equal(m2.translatorcomment, 'unsure about <this> & that');
  assert.match(added.slice(m2.start, m2.end), /\n {8}<translatorcomment>unsure about &lt;this&gt; &amp; that<\/translatorcomment>\n {8}<translation/);

  const replaced = serializeTs(doc2, new Map([[m.key, { ...base, comment: 'second' }]]));
  assert.equal(parseTs(replaced).messages.find((x) => x.key === m.key).translatorcomment, 'second');

  const removed = serializeTs(doc2, new Map([[m.key, { ...base, comment: '' }]]));
  assert.equal(removed, sampleText);
});

test('plural messages are written with one numerusform per form', () => {
  const doc = parseTs(sampleText);
  const m = doc.messages.find((x) => x.numerus && !isObsolete(x));
  const out = serializeTs(doc, new Map([[m.key, { forms: ['eins %n', 'viele %n', ''], unfinished: true }]]));
  const got = parseTs(out).messages.find((x) => x.key === m.key);
  assert.deepEqual(got.forms, ['eins %n', 'viele %n', '']);
  assert.equal(got.type, 'unfinished');
});

test('escaping matches Qt', () => {
  assert.equal(escapeXml(`a&b<c>d"e'f`), 'a&amp;b&lt;c&gt;d&quot;e&apos;f');
  assert.equal(escapeXml('x y　z'), 'x&#xa0;y&#x3000;z');
  assert.equal(escapeXml('tab\tnl\n'), 'tab\tnl\n');
  assert.equal(escapeXml('bell\u0007'), 'bell<byte value="x7"/>');
  assert.equal(escapeXml('日本語 émoji 🙂'), '日本語 émoji 🙂');
  for (const s of ['bell\u0007', 'a&b', 'x y', '🙂']) assert.equal(unescapeXml(escapeXml(s)), s);
});

test('manifest lists every translation file with correct counts', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'site', 'data', 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.files.map((f) => f.file).sort(), files);
  for (const entry of manifest.files) {
    const s = stats(parseTs(readFileSync(join(tsDir, entry.file), 'utf8')));
    assert.equal(entry.total, s.total, entry.file);
    assert.equal(entry.finished, s.finished, entry.file);
  }
});

const sectionsDef = JSON.parse(readFileSync(join(root, 'site', 'data', 'sections.json'), 'utf8'));
const sectionOf = makeSectionResolver(sectionsDef);
const sectionIds = listSections(sectionsDef).map((s) => s.id);

test('section ids are unique and usable in file names', () => {
  assert.equal(new Set(sectionIds).size, sectionIds.length);
  for (const id of sectionIds) assert.match(id, /^[a-z0-9_]+$/);
});

for (const file of files) {
  const text = readFileSync(join(tsDir, file), 'utf8');

  test(`${file}: a subset with every message reproduces the file`, () => {
    assert.equal(serializeSubset(parseTs(text), () => true, new Map()), text);
  });

  test(`${file}: section files partition the active strings`, () => {
    const doc = parseTs(text);
    const seen = new Map();
    for (const id of sectionIds) {
      const part = parseTs(serializeSubset(doc, (m) => !isObsolete(m) && sectionOf(m) === id, new Map(), { file, section: id, base: 'abc' }));
      assert.equal(part.meta.section, id);
      for (const m of part.messages) {
        assert.ok(!seen.has(m.key), `${m.key} in two sections`);
        seen.set(m.key, id);
        assert.deepEqual(m.forms, doc.messages.find((x) => x.key === m.key).forms);
      }
    }
    const active = doc.messages.filter((m) => !isObsolete(m));
    assert.equal(seen.size, active.length);
    for (const s of sectionIds.filter((id) => id !== sectionsDef.fallback.id)) {
      // Every configured section exists in at least the reference-sized files.
      if (active.length > 1000) assert.ok([...seen.values()].includes(s), `section ${s} is empty in ${file}`);
    }
  });
}

test('section file metadata is recorded and sanitized', () => {
  const doc = parseTs(sampleText);
  const out = serializeSubset(doc, (m) => sectionOf(m) === 'debug', new Map(), { file: 'wfview_de.ts', section: 'debug', note: 'a b--c>' });
  assert.match(out, /^<\?xml[^\n]*\n<!DOCTYPE TS>\n<!-- webtranslate file=wfview_de\.ts section=debug note=a_b_c_ -->\n<TS /);
  assert.deepEqual(parseTs(out).meta, { file: 'wfview_de.ts', section: 'debug', note: 'a_b_c_' });
});
