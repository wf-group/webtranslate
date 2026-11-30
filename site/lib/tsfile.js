// Qt Linguist .ts reader/writer.
//
// The writer never re-serializes the whole document. It keeps the original
// file text and rewrites only the <message> blocks that changed, using the
// same escaping and layout as Qt's lupdate/linguist (src/linguist/shared/ts.cpp).
// An unmodified document therefore exports byte-for-byte identical, and a
// modified one diffs cleanly against upstream.
//
// No DOM dependency: runs in browsers and in Node (tests, manifest builder).

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function unescapeXml(s) {
  return s.replace(
    /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));|<byte\s+value="(x?)([0-9a-fA-F]+)"\s*\/>/g,
    (m, hex, dec, name, bx, bval) => {
      if (hex) return String.fromCodePoint(parseInt(hex, 16));
      if (dec) return String.fromCodePoint(parseInt(dec, 10));
      if (name) return NAMED[name];
      return String.fromCharCode(parseInt(bval, bx ? 16 : 10));
    },
  );
}

// Mirrors QChar::isSpace() for code points above 0x7f.
const QT_SPACE = /[\p{Zs}\p{Zl}\p{Zp}\u0085]/u;

// Mirrors protect() in Qt's ts.cpp.
export function escapeXml(str) {
  let out = '';
  for (const ch of str) {
    switch (ch) {
      case '"': out += '&quot;'; break;
      case '&': out += '&amp;'; break;
      case '>': out += '&gt;'; break;
      case '<': out += '&lt;'; break;
      case "'": out += '&apos;'; break;
      default: {
        const c = ch.codePointAt(0);
        if ((c < 0x20 || (c > 0x7f && QT_SPACE.test(ch))) && c !== 0x0a && c !== 0x09) {
          out += c <= 0x20 ? `<byte value="x${c.toString(16)}"/>` : `&#x${c.toString(16)};`;
        } else {
          out += ch;
        }
      }
    }
  }
  return out;
}

function attrs(s) {
  const out = {};
  for (const m of s.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = unescapeXml(m[2]);
  return out;
}

function child(body, tag) {
  const m = body.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? unescapeXml(m[1]) : null;
}

const TRANSLATION_RE = /<translation\b([^>]*?)(?:\/>|>([\s\S]*?)<\/translation>)/;
const TCOMMENT_RE = /<translatorcomment>[\s\S]*?<\/translatorcomment>/;

export const SEP = '\u0004';

/**
 * Parse a .ts file.
 * @returns {{text: string, language: string, sourceLanguage: string, version: string, messages: object[]}}
 */
export function parseTs(text) {
  const tsTag = text.match(/<TS\b([^>]*)>/);
  if (!tsTag) throw new Error('Not a Qt translation (.ts) file: no <TS> element found.');
  const tsAttrs = attrs(tsTag[1]);

  const messages = [];
  const seen = new Map();
  let context = '';
  const re = /<context>\s*<name>([\s\S]*?)<\/name>|<message\b([^>]*)>([\s\S]*?)<\/message>/g;
  for (let m; (m = re.exec(text)); ) {
    if (m[1] !== undefined) {
      context = unescapeXml(m[1]);
      continue;
    }
    const mAttrs = attrs(m[2]);
    const body = m[3];
    const numerus = mAttrs.numerus === 'yes';

    const locations = [];
    let lastFile = '';
    for (const l of body.matchAll(/<location\b([^>]*)\/>/g)) {
      const a = attrs(l[1]);
      if (a.filename !== undefined) lastFile = a.filename;
      locations.push({ filename: lastFile, line: a.line ?? '' });
    }

    const t = body.match(TRANSLATION_RE);
    const tAttrs = t ? attrs(t[1]) : {};
    const inner = t ? (t[2] ?? '') : '';
    const forms = numerus
      ? [...inner.matchAll(/<numerusform\b[^>]*?(?:\/>|>([\s\S]*?)<\/numerusform>)/g)].map((f) => unescapeXml(f[1] ?? ''))
      : [unescapeXml(inner)];

    const source = child(body, 'source') ?? '';
    const comment = child(body, 'comment') ?? '';
    let key = context + SEP + source + SEP + comment;
    const dup = seen.get(key) ?? 0;
    seen.set(key, dup + 1);
    if (dup) key += SEP + dup;

    messages.push({
      index: messages.length,
      key,
      context,
      id: mAttrs.id ?? null,
      numerus,
      source,
      oldsource: child(body, 'oldsource'),
      comment,
      extracomment: child(body, 'extracomment'),
      translatorcomment: child(body, 'translatorcomment'),
      locations,
      type: tAttrs.type ?? '',
      forms,
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  const meta = {};
  const note = text.slice(0, tsTag.index).match(/<!--\s*webtranslate\b([\s\S]*?)-->/);
  if (note) for (const kv of note[1].matchAll(/([\w-]+)=(\S+)/g)) meta[kv[1]] = kv[2];

  return {
    text,
    tsStart: tsTag.index,
    tsOpenEnd: tsTag.index + tsTag[0].length,
    meta,
    language: tsAttrs.language ?? '',
    sourceLanguage: tsAttrs.sourcelanguage ?? '',
    version: tsAttrs.version ?? '',
    messages,
  };
}

export function isObsolete(msg) {
  return msg.type === 'vanished' || msg.type === 'obsolete';
}

function translationElement(msg, type, forms) {
  let s = '<translation' + (type ? ` type="${type}"` : '');
  if (msg.numerus) {
    s += '>';
    const list = forms.length ? forms : [''];
    for (const f of list) s += `\n            <numerusform>${escapeXml(f)}</numerusform>`;
    s += '\n        </translation>';
  } else {
    s += '>' + escapeXml(forms[0] ?? '') + '</translation>';
  }
  return s;
}

/**
 * Rewrite one <message> block's translation and translator comment.
 * change: { forms: string[], type?: string, unfinished?: boolean, comment?: string }
 */
export function rewriteMessage(block, msg, change) {
  const type = change.type ?? (change.unfinished ? 'unfinished' : '');
  let out = block.replace(TRANSLATION_RE, () => translationElement(msg, type, change.forms));

  const newComment = change.comment ?? msg.translatorcomment ?? '';
  if (newComment !== (msg.translatorcomment ?? '')) {
    const el = `<translatorcomment>${escapeXml(newComment)}</translatorcomment>`;
    if (TCOMMENT_RE.test(out)) {
      out = newComment
        ? out.replace(TCOMMENT_RE, () => el)
        : out.replace(new RegExp(`\\n[ \\t]*${TCOMMENT_RE.source}`), '');
    } else if (newComment) {
      out = out.replace(/(\n[ \t]*)<translation\b/, (all, ws) => `${ws}${el}${all}`);
    }
  }
  return out;
}

/**
 * Serialize a parsed document, applying changes.
 * @param doc result of parseTs
 * @param changes Map<key, change> (see rewriteMessage)
 */
export function serializeTs(doc, changes) {
  let out = '';
  let pos = 0;
  for (const msg of doc.messages) {
    const ch = changes.get(msg.key);
    if (!ch) continue;
    out += doc.text.slice(pos, msg.start) + rewriteMessage(doc.text.slice(msg.start, msg.end), msg, ch);
    pos = msg.end;
  }
  return out + doc.text.slice(pos);
}

/**
 * Write a .ts file holding only some of the document's messages, grouped in
 * their contexts, in lupdate's layout. Unchanged messages are copied verbatim.
 * @param include msg => boolean
 * @param meta optional { key: value } recorded in a leading XML comment
 */
export function serializeSubset(doc, include, changes, meta = null) {
  let out = doc.text.slice(0, doc.tsStart);
  if (meta) {
    const pairs = Object.entries(meta).map(([k, v]) => `${k}=${String(v).replace(/\s|--|>/g, '_')}`);
    out += `<!-- webtranslate ${pairs.join(' ')} -->\n`;
  }
  out += doc.text.slice(doc.tsStart, doc.tsOpenEnd) + '\n';
  let open = null;
  for (const msg of doc.messages) {
    if (!include(msg)) continue;
    if (msg.context !== open) {
      if (open !== null) out += '</context>\n';
      out += `<context>\n    <name>${escapeXml(msg.context)}</name>\n`;
      open = msg.context;
    }
    const block = doc.text.slice(msg.start, msg.end);
    const ch = changes.get(msg.key);
    out += `    ${ch ? rewriteMessage(block, msg, ch) : block}\n`;
  }
  if (open !== null) out += '</context>\n';
  return out + '</TS>\n';
}

/** Most common number of plural forms among this file's numerus messages, or 0 if unknown. */
export function detectPluralCount(doc) {
  const counts = new Map();
  for (const m of doc.messages) {
    if (!m.numerus || isObsolete(m)) continue;
    counts.set(m.forms.length, (counts.get(m.forms.length) ?? 0) + 1);
  }
  let best = 0, bestN = 0;
  for (const [len, n] of counts) if (n > bestN) [best, bestN] = [len, n];
  return best;
}

export function stats(doc) {
  let total = 0, finished = 0, obsolete = 0;
  for (const m of doc.messages) {
    if (isObsolete(m)) { obsolete++; continue; }
    total++;
    if (m.type !== 'unfinished' && m.forms.some((f) => f !== '')) finished++;
  }
  return { total, finished, unfinished: total - finished, obsolete };
}
