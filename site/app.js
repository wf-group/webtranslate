import { parseTs, serializeTs, isObsolete, detectPluralCount } from './lib/tsfile.js';
import { pluralInfo } from './lib/plural.js';
import config from './config.js';

const $ = (id) => document.getElementById(id);
const STORE = 'wfview-webtranslate:v1:';
const FIELD_SIZING = CSS.supports?.('field-sizing', 'content');

const S = {
  manifest: null,
  entry: null,
  doc: null,
  plural: null,
  rows: [], // every message in file order
  byKey: new Map(),
  nav: [], // editable rows currently shown, in order
  active: null, // row the user is on
  snapshot: null, // { row, state } captured when entering a row, for Esc
  saveTimer: 0,
};

/* ---------- state helpers ---------- */

const clone = (st) => ({ forms: [...st.forms], unfinished: st.unfinished, comment: st.comment });
const sameState = (a, b) =>
  a.unfinished === b.unfinished && a.comment === b.comment &&
  a.forms.length === b.forms.length && a.forms.every((f, i) => f === b.forms[i]);
const isChanged = (r) => r.editable && !sameState(r.orig, r.cur);

function statusOf(st) {
  if (st.forms.every((f) => f === '')) return 'untranslated';
  return st.unfinished ? 'review' : 'done';
}

function makeRow(m) {
  const editable = !isObsolete(m);
  const forms = [...m.forms];
  if (m.numerus && editable) while (forms.length < S.plural.count) forms.push('');
  const orig = { forms, unfinished: m.type === 'unfinished', comment: m.translatorcomment ?? '' };
  return { m, editable, orig, cur: clone(orig), touched: false, warnings: [], el: null, navIdx: -1 };
}

/* ---------- warnings ---------- */

const PH_RE = /%(?:L?\d{1,2}|n)/g;
const placeholders = (s, withN) =>
  new Set((s.match(PH_RE) ?? []).map((p) => p.replace('%L', '%')).filter((p) => withN || p !== '%n'));
const stripEntities = (s) => s.replace(/&&/g, '').replace(/&(?:[a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);/g, '');
const hasMnemonic = (s) => /&[^&\s]/.test(stripEntities(s));
const edgeWs = (s) => [s.match(/^[ \t\n]*/)[0], s.match(/[ \t\n]*$/)[0]];
const breaks = (s) => (s.trim().match(/\n/g) ?? []).length;

function computeWarnings(r) {
  const out = [];
  const src = r.m.source;
  const rich = /^\s*</.test(src);
  const filled = r.cur.forms.map((f, i) => [f, i]).filter(([f]) => f !== '');
  if (!filled.length) return out;
  const label = (i) => (r.m.numerus ? `${S.plural.labels[i] ?? `form ${i + 1}`}: ` : '');

  const srcPh = placeholders(src, !r.m.numerus);
  for (const [f, i] of filled) {
    const tPh = placeholders(f, !r.m.numerus);
    const missing = [...srcPh].filter((p) => !tPh.has(p));
    const extra = [...tPh].filter((p) => !srcPh.has(p));
    if (missing.length) out.push(`${label(i)}missing ${missing.join(', ')}`);
    if (extra.length) out.push(`${label(i)}${extra.join(', ')} not in the original`);
  }
  if (r.m.numerus && src.includes('%n') && !filled.some(([f]) => f.includes('%n'))) {
    out.push('none of the plural forms contain %n');
  }
  if (rich) return out;

  if (hasMnemonic(src) && filled.some(([f]) => !hasMnemonic(f))) {
    out.push('missing the & keyboard-shortcut marker');
  }
  const [sl, st] = edgeWs(src);
  if (filled.some(([f]) => { const [l, t] = edgeWs(f); return l !== sl || t !== st; })) {
    out.push('spaces or line breaks at the start or end differ from the original');
  }
  const sb = breaks(src);
  for (const [f, i] of filled) {
    const tb = breaks(f);
    if (tb !== sb) out.push(`${label(i)}original has ${sb} line break${sb === 1 ? '' : 's'}, translation has ${tb}`);
  }
  const longest = Math.max(...filled.map(([f]) => f.length));
  if (src.length >= 3 && longest > src.length * 1.5 + 8) {
    out.push(`much longer than the original (${longest} vs ${src.length} characters)`);
  }
  return out;
}

/* ---------- rendering ---------- */

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function showWhitespace(s) {
  const m = s.match(/^([ \t\n]*)([\s\S]*?)([ \t\n]*)$/);
  const mark = (w) =>
    w ? `<span class="ws" title="whitespace">${w.replace(/ /g, '·').replace(/\t/g, '→').replace(/\n/g, '↵\n')}</span>` : '';
  return mark(m[1]) + esc(m[2]) + mark(m[3]);
}

function locationLinks(m) {
  const up = S.manifest.upstream;
  const links = m.locations.slice(0, 3).map((l) => {
    const path = l.filename.replace(/^(\.\.\/)+/, '');
    const url = `https://github.com/${up.repo}/blob/${up.sha || up.ref}/${path}${l.line ? `#L${l.line}` : ''}`;
    return `<a href="${esc(url)}" target="_blank" rel="noopener" tabindex="-1" title="${esc(path)}">${esc(path.split('/').pop())}${l.line ? `:${esc(l.line)}` : ''}</a>`;
  });
  if (m.locations.length > 3) links.push(`<span>+${m.locations.length - 3} more</span>`);
  return links.join(' ');
}

function rowsFor(text, src) {
  const lines = Math.max(text.split('\n').length, src.split('\n').length);
  return Math.min(12, lines + Math.floor(Math.max(text.length, src.length) / 60));
}

function rowHtml(r) {
  const m = r.m;
  const ro = !r.editable;
  const lang = esc(S.entry.code.replace(/_/g, '-'));
  const meta = [];
  if (m.comment) meta.push(`<div class="devnote"><b>Developer context:</b> ${esc(m.comment)}</div>`);
  if (m.extracomment) meta.push(`<div class="devnote"><b>Developer note:</b> ${esc(m.extracomment)}</div>`);
  if (m.numerus) meta.push(`<div class="devnote">Plural: %n is the number. Fill in one box per form.</div>`);
  if (ro) meta.push(`<div class="devnote">Removed from wfview (${esc(m.type)}). Shown for reference only.</div>`);
  const loc = m.locations.length ? `<div class="loc">${locationLinks(m)}</div>` : '';

  const boxes = r.cur.forms.map((f, i) => {
    const label = m.numerus ? (S.plural.labels[i] ?? `form ${i + 1}`) : '';
    return `<label class="form">${label ? `<span class="form-label">${esc(label)}</span>` : ''}<textarea class="t" data-f="${i}" lang="${lang}" dir="auto" spellcheck="true" rows="${rowsFor(f, m.source)}" aria-label="Translation${label ? `, ${esc(label)}` : ''}"${ro ? ' readonly tabindex="-1"' : ''}>${esc(f)}</textarea></label>`;
  }).join('');

  return `<tr class="msg${ro ? ' obsolete' : ''}" data-i="${m.index}">
<td class="src"><div class="srctext" lang="en">${showWhitespace(m.source)}</div>${meta.join('')}${loc}</td>
<td class="tr">${boxes}<ul class="warn"></ul></td>
<td class="st">${ro ? '<span class="badge obsolete">Removed</span>' : `<span class="badge"></span>
<div class="state-group" role="radiogroup" aria-label="Status">
<label class="state-opt done"><input type="radio" class="state" name="st-${m.index}" value="done" tabindex="-1"> Done</label>
<label class="state-opt review"><input type="radio" class="state" name="st-${m.index}" value="review" tabindex="-1"> Needs review</label>
</div>
<button type="button" class="revert link" tabindex="-1" title="Restore the upstream version of this string">Revert</button>`}</td>
<td class="cm"><textarea class="c" rows="1" dir="auto" tabindex="-1" placeholder="${ro ? '' : 'Note for the maintainers'}" aria-label="Translator note"${ro ? ' readonly' : ''}>${esc(r.cur.comment)}</textarea></td>
</tr>`;
}

function updateRowUI(r) {
  if (!r.el || !r.editable) return;
  r.warnings = computeWarnings(r);
  const st = statusOf(r.cur);
  const changed = isChanged(r);
  r.el.classList.toggle('changed', changed);
  r.el.classList.toggle('has-warn', r.warnings.length > 0);
  r.el.dataset.status = st;
  const badge = r.el.querySelector('.badge');
  const untranslated = st === 'untranslated';
  badge.className = `badge ${untranslated ? 'untranslated' : 'edited'}`;
  badge.textContent = untranslated ? `Untranslated${changed ? ' · edited' : ''}` : 'Edited';
  badge.hidden = !untranslated && !changed;
  for (const radio of r.el.querySelectorAll('input.state')) {
    radio.checked = !untranslated && radio.value === (r.cur.unfinished ? 'review' : 'done');
    radio.disabled = untranslated;
  }
  r.el.querySelector('.revert').hidden = !changed;
  r.el.querySelector('.warn').innerHTML = r.warnings.map((w) => `<li>${esc(w)}</li>`).join('');
}

function syncInputs(r) {
  if (!r.el) return;
  r.el.querySelectorAll('textarea.t').forEach((ta, i) => { ta.value = r.cur.forms[i]; fit(ta); });
  r.el.querySelector('textarea.c').value = r.cur.comment;
}

function fit(ta) {
  if (FIELD_SIZING) return;
  ta.style.height = 'auto';
  ta.style.height = `${ta.scrollHeight + 2}px`;
}

function rowMatches(r, f) {
  if (!r.editable && !f.obsolete) return false;
  if (f.context && r.m.context !== f.context) return false;
  if (f.status !== 'all') {
    if (!r.editable) return false;
    const st = statusOf(r.cur);
    if (f.status === 'todo' && st === 'done') return false;
    if (['untranslated', 'review', 'done'].includes(f.status) && st !== f.status) return false;
    if (f.status === 'changed' && !isChanged(r)) return false;
    if (f.status === 'warn' && !computeWarnings(r).length) return false;
  }
  if (f.q) {
    const hay = [r.m.source, ...r.cur.forms, r.cur.comment, r.m.context, r.m.comment,
      r.m.extracomment ?? '', ...r.m.locations.map((l) => l.filename)].join('\n').toLowerCase();
    if (!hay.includes(f.q)) return false;
  }
  return true;
}

function render() {
  const f = {
    q: $('search').value.trim().toLowerCase(),
    status: $('status-filter').value,
    context: $('context-filter').value,
    obsolete: $('show-obsolete').checked,
  };
  for (const r of S.rows) { r.el = null; r.navIdx = -1; }
  const view = S.rows.filter((r) => rowMatches(r, f));

  let html = '';
  let ctx = null;
  for (const r of view) {
    if (r.m.context !== ctx) {
      ctx = r.m.context;
      html += `<tr class="ctx"><th colspan="4">${esc(ctx)}</th></tr>`;
    }
    html += rowHtml(r);
  }
  const tbody = $('rows');
  tbody.innerHTML = html;
  const els = tbody.querySelectorAll('tr.msg');
  view.forEach((r, i) => { r.el = els[i]; });
  S.nav = view.filter((r) => r.editable);
  S.nav.forEach((r, i) => { r.navIdx = i; });
  for (const r of view) updateRowUI(r);
  if (!FIELD_SIZING) tbody.querySelectorAll('textarea').forEach(fit);
  if (S.active?.el) S.active.el.classList.add('active');

  $('grid').hidden = view.length === 0;
  $('no-match').hidden = view.length !== 0;
}

function updateProgress() {
  const n = { done: 0, review: 0, untranslated: 0, changed: 0, warn: 0 };
  let total = 0;
  for (const r of S.rows) {
    if (!r.editable) continue;
    total++;
    n[statusOf(r.cur)]++;
    if (isChanged(r)) n.changed++;
  }
  const pct = total ? Math.round((n.done / total) * 100) : 0;
  $('meter').style.width = `${pct}%`;
  $('progress-text').textContent =
    `${n.done} of ${total} done (${pct}%) · ${n.review} need review · ${n.untranslated} untranslated · ${n.changed} changed by you`;
  $('progress').hidden = false;

  const counts = { all: total, todo: n.review + n.untranslated, untranslated: n.untranslated,
    review: n.review, done: n.done, changed: n.changed };
  for (const opt of $('status-filter').options) {
    opt.dataset.base ??= opt.textContent;
    opt.textContent = counts[opt.value] !== undefined ? `${opt.dataset.base} — ${counts[opt.value]}` : opt.dataset.base;
  }
}

/* ---------- navigation ---------- */

function headerBottom() {
  return document.querySelector('.bar').getBoundingClientRect().bottom;
}

function ensureVisible(el) {
  const top = headerBottom() + 8;
  const rect = el.getBoundingClientRect();
  if (rect.top >= top && rect.bottom <= window.innerHeight - 8) return;
  const room = window.innerHeight - top;
  const offset = rect.height > room * 0.7 ? 0 : room * 0.25;
  window.scrollBy({ top: rect.top - top - offset });
}

function setActive(r) {
  if (S.active === r) return;
  S.active?.el?.classList.remove('active');
  S.active = r;
  r?.el?.classList.add('active');
}

function focusRow(r, which = 0) {
  if (!r?.el) return;
  const boxes = r.el.querySelectorAll('textarea.t');
  const ta = which === 'last' ? boxes[boxes.length - 1] : boxes[Math.min(which, boxes.length - 1)];
  ta.focus({ preventScroll: true });
  ensureVisible(r.el);
}

function highlightRow(r) {
  if (!r?.el) return;
  setActive(r);
  ensureVisible(r.el);
}

function neighbour(r, dir) {
  if (!S.nav.length) return null;
  if (!r || r.navIdx < 0) return dir > 0 ? S.nav[0] : S.nav[S.nav.length - 1];
  return S.nav[r.navIdx + dir] ?? null;
}

function moveRow(r, dir, { focus = true } = {}) {
  const next = neighbour(r, dir);
  if (!next) { toast(dir > 0 ? 'That was the last string in this view.' : 'This is the first string in this view.'); return; }
  focus ? focusRow(next, dir < 0 ? 'last' : 0) : highlightRow(next);
}

function nextTodo(r, { focus = true } = {}) {
  const n = S.nav.length;
  const start = r && r.navIdx >= 0 ? r.navIdx : -1;
  for (let k = 1; k <= n; k++) {
    const cand = S.nav[(start + k + n) % n];
    if (cand === r) continue;
    if (statusOf(cand.cur) !== 'done') {
      if (start >= 0 && (start + k) >= n) toast('Wrapped around to the top.');
      focus ? focusRow(cand) : highlightRow(cand);
      return;
    }
  }
  toast(n ? 'Nothing left to do in this view.' : 'No strings in this view.');
}

function nextField(ta, r) {
  const i = Number(ta.dataset.f);
  const boxes = r.el.querySelectorAll('textarea.t');
  if (i + 1 < boxes.length) boxes[i + 1].focus();
  else moveRow(r, 1);
}

/* ---------- editing ---------- */

const rowOf = (el) => {
  const tr = el.closest?.('tr.msg');
  return tr ? S.rows[Number(tr.dataset.i)] : null;
};

function edited(r) {
  updateRowUI(r);
  updateProgress();
  scheduleSave();
}

function accept(r) {
  if (r.cur.forms.every((f) => f === '')) {
    toast('Left as untranslated: the box is empty.');
    return;
  }
  r.cur.unfinished = false;
  r.touched = true;
  edited(r);
}

function toggleReview(r) {
  if (statusOf(r.cur) === 'untranslated') { toast('Type a translation first.'); return; }
  r.cur.unfinished = !r.cur.unfinished;
  r.touched = true;
  edited(r);
}

function replaceText(ta, text) {
  ta.focus();
  ta.select();
  // execCommand keeps the browser's undo history intact; fall back if unavailable.
  if (!document.execCommand?.('insertText', false, text)) {
    ta.setRangeText(text, 0, ta.value.length, 'end');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function escapeKey(r, ta) {
  const snap = S.snapshot?.row === r ? S.snapshot.state : null;
  if (snap && !sameState(snap, r.cur)) {
    r.cur = clone(snap);
    syncInputs(r);
    edited(r);
    ta.select();
    toast('Changes to this string undone.');
  } else {
    ta.blur();
  }
}

function wireGrid() {
  const tbody = $('rows');

  tbody.addEventListener('focusin', (e) => {
    const ta = e.target;
    if (ta.tagName !== 'TEXTAREA') return;
    const r = rowOf(ta);
    setActive(r);
    if (S.snapshot?.row !== r) S.snapshot = { row: r, state: clone(r.cur) };
    ta.select();
  });

  // Keep the select-all from focusin when the box was entered with a click:
  // the mouseup would otherwise collapse the selection to a caret.
  tbody.addEventListener('mousedown', (e) => {
    const ta = e.target.closest('textarea');
    if (ta && document.activeElement !== ta) ta.dataset.mouseFocus = '1';
  });
  tbody.addEventListener('mouseup', (e) => {
    const ta = e.target.closest('textarea');
    if (ta?.dataset.mouseFocus) {
      delete ta.dataset.mouseFocus;
      if (ta.selectionStart === ta.selectionEnd) { e.preventDefault(); ta.select(); }
    }
  });
  tbody.addEventListener('focusout', (e) => { if (e.target.dataset) delete e.target.dataset.mouseFocus; });

  tbody.addEventListener('input', (e) => {
    const ta = e.target;
    const r = rowOf(ta);
    if (!r?.editable) return;
    if (ta.classList.contains('t')) {
      r.cur.forms[Number(ta.dataset.f)] = ta.value;
      // Typing a translation marks it done, unless "needs review" was set by hand.
      if (!r.touched) r.cur.unfinished = r.cur.forms.every((f) => f === '');
    } else {
      r.cur.comment = ta.value;
    }
    fit(ta);
    edited(r);
  });

  tbody.addEventListener('change', (e) => {
    if (!e.target.classList.contains('state')) return;
    const r = rowOf(e.target);
    r.cur.unfinished = e.target.value === 'review';
    r.touched = true;
    edited(r);
  });

  tbody.addEventListener('click', (e) => {
    const btn = e.target.closest('button.revert');
    if (!btn) return;
    const r = rowOf(btn);
    r.cur = clone(r.orig);
    r.touched = false;
    syncInputs(r);
    edited(r);
    focusRow(r);
  });

  tbody.addEventListener('keydown', (e) => {
    const ta = e.target;
    if (ta.tagName !== 'TEXTAREA') return;
    const r = rowOf(ta);
    if (!r?.editable) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const plainAlt = e.altKey && !ctrl;

    if (ta.classList.contains('c')) {
      if (ctrl && e.key === 'Enter') { e.preventDefault(); accept(r); nextTodo(r); return; }
      if (e.key === 'Escape' || (plainAlt && e.code === 'KeyM') || (e.key === 'Enter' && !e.shiftKey && !ctrl && !e.altKey)) {
        e.preventDefault();
        focusRow(r);
      }
      return;
    }

    if (e.key === 'Enter') {
      if (ctrl && e.shiftKey) { e.preventDefault(); nextTodo(r); return; }
      if (ctrl) { e.preventDefault(); accept(r); nextTodo(r); return; }
      const i = Number(ta.dataset.f);
      const multiline = r.m.source.includes('\n') || r.cur.forms[i].includes('\n');
      if (!e.shiftKey && !e.altKey && !multiline) { e.preventDefault(); nextField(ta, r); }
      return;
    }
    if (plainAlt && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      moveRow(r, e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (ctrl && !e.shiftKey && !e.altKey && e.code === 'KeyB') { e.preventDefault(); replaceText(ta, r.m.source); return; }
    if (plainAlt && e.code === 'KeyR') { e.preventDefault(); toggleReview(r); return; }
    if (plainAlt && e.code === 'KeyM') { e.preventDefault(); r.el.querySelector('textarea.c').focus(); return; }
    if (e.key === 'Escape') { e.preventDefault(); escapeKey(r, ta); }
  });
}

function wireGlobalKeys() {
  document.addEventListener('keydown', (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && !e.shiftKey && !e.altKey && e.code === 'KeyS') { e.preventDefault(); exportFile(); return; }
    if (e.defaultPrevented || ctrl || e.altKey) return;
    if (e.target.closest?.('input, textarea, select, button, a, [contenteditable], dialog')) return;
    if (!S.doc) return;
    switch (e.key) {
      case '/': e.preventDefault(); $('search').focus(); break;
      case '?': e.preventDefault(); $('help-dialog').showModal(); break;
      case 'n': e.preventDefault(); nextTodo(S.active, { focus: false }); break;
      case 'j': case 'ArrowDown':
        if (e.key === 'ArrowDown' && !S.active) return;
        e.preventDefault(); moveRow(S.active, 1, { focus: false }); break;
      case 'k': case 'ArrowUp':
        if (e.key === 'ArrowUp' && !S.active) return;
        e.preventDefault(); moveRow(S.active, -1, { focus: false }); break;
      case 'Enter': case 'i':
        e.preventDefault();
        focusRow(S.active?.el ? S.active : S.nav[0]);
        break;
    }
  });
}

function wireFilters() {
  let t = 0;
  const search = $('search');
  search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(render, 150); });
  search.addEventListener('focus', () => search.select());
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      clearTimeout(t); render();
      if (S.nav.length) focusRow(S.nav[0]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (search.value) { search.value = ''; render(); }
      if (S.active?.el) focusRow(S.active); else search.blur();
    }
  });
  for (const id of ['status-filter', 'context-filter', 'show-obsolete']) $(id).addEventListener('change', render);
}

/* ---------- persistence ---------- */

const storeKey = () => STORE + S.entry.file;

function save() {
  clearTimeout(S.saveTimer);
  S.saveTimer = 0;
  if (!S.entry) return;
  const edits = {};
  let n = 0;
  for (const r of S.rows) {
    if (!isChanged(r)) continue;
    edits[r.m.key] = { f: r.cur.forms, u: r.cur.unfinished, c: r.cur.comment, t: r.touched };
    n++;
  }
  try {
    if (n) localStorage.setItem(storeKey(), JSON.stringify({ sha: S.manifest.upstream.sha, savedAt: new Date().toISOString(), edits }));
    else localStorage.removeItem(storeKey());
  } catch (err) {
    toast(`Could not save your work in this browser (${err.name}). Export now to keep it.`, 8000);
  }
}

function scheduleSave() {
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(save, 400);
}

function flushSave() {
  if (S.saveTimer) save();
}

function restore() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(storeKey()) ?? 'null'); } catch { saved = null; }
  if (!saved?.edits) return;
  let applied = 0, lost = 0;
  for (const [key, e] of Object.entries(saved.edits)) {
    const r = S.byKey.get(key);
    if (!r?.editable || !Array.isArray(e.f) || e.f.length !== r.orig.forms.length) { lost++; continue; }
    r.cur = { forms: e.f.map(String), unfinished: !!e.u, comment: String(e.c ?? '') };
    r.touched = !!e.t;
    applied++;
  }
  if (applied || lost) {
    let msg = `Restored ${applied} edit${applied === 1 ? '' : 's'} from your last visit.`;
    if (lost) msg += ` ${lost} no longer match the current wfview strings and were dropped.`;
    toast(msg, 6000);
  }
}

/* ---------- import / export ---------- */

function langName(code) {
  const tag = code.replace(/_/g, '-');
  let en = code, native = code;
  try { en = new Intl.DisplayNames(['en'], { type: 'language' }).of(tag) ?? code; } catch { /* keep code */ }
  try { native = new Intl.DisplayNames([tag], { type: 'language' }).of(tag) ?? code; } catch { /* keep code */ }
  return { en, native };
}

function exportSummary() {
  const up = S.manifest.upstream;
  const changed = S.rows.filter(isChanged);
  const by = { done: 0, review: 0, untranslated: 0 };
  let notes = 0;
  for (const r of changed) {
    by[statusOf(r.cur)]++;
    if (r.cur.comment !== r.orig.comment) notes++;
  }
  const credit = $('credit-name').value.trim();
  const lines = [
    `wfview translation update: ${langName(S.entry.code).en} (${S.entry.code}), file ${S.entry.file}`,
    `Based on ${up.repo} ${up.ref} @ ${up.sha.slice(0, 9)}${up.date ? ` (${up.date.slice(0, 10)})` : ''}`,
    `Strings changed: ${changed.length} (${by.done} done, ${by.review} need review${by.untranslated ? `, ${by.untranslated} cleared` : ''})`,
  ];
  if (notes) lines.push(`Translator notes added or changed: ${notes}`);
  if (credit) lines.push(`Please credit: ${credit}`);
  return lines.join('\n');
}

function refreshExportDialog() {
  const summary = exportSummary();
  $('export-summary').value = summary;
  const mail = $('mailto');
  if (config.contactEmail) {
    const subject = `wfview translation: ${langName(S.entry.code).en} (${S.entry.code})`;
    const body = `${summary}\n\n(The file ${S.entry.file} is attached.)\n`;
    mail.href = `mailto:${config.contactEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    mail.hidden = false;
  }
}

function exportFile() {
  if (!S.doc) return;
  flushSave();
  const changes = new Map();
  for (const r of S.rows) {
    if (isChanged(r)) changes.set(r.m.key, { forms: r.cur.forms, unfinished: r.cur.unfinished, comment: r.cur.comment });
  }
  if (!changes.size && !confirm("You haven't changed anything yet. Export the unchanged file anyway?")) return;

  const blob = new Blob([serializeTs(S.doc, changes)], { type: 'application/xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = S.entry.file;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);

  $('export-file-line').innerHTML =
    `Saved <b>${esc(S.entry.file)}</b> with ${changes.size} changed string${changes.size === 1 ? '' : 's'}. Keep the file name as it is.`;
  $('export-send-line').innerHTML = config.contactEmail
    ? `Email it to ${esc(config.contactName)} at <a href="mailto:${esc(config.contactEmail)}">${esc(config.contactEmail)}</a>, with the summary below.`
    : `Email it to ${esc(config.contactName)}, with the summary below.`;
  refreshExportDialog();
  $('export-dialog').showModal();
}

async function importFile(file) {
  let doc;
  try {
    doc = parseTs(await file.text());
  } catch (err) {
    toast(`Could not read ${file.name}: ${err.message}`, 8000);
    return;
  }
  // Browsers rename repeat downloads, e.g. "wfview_de (1).ts".
  const code = file.name.match(/^wfview_(.+?)(?:[ _-]?\(\d+\))?\.ts$/)?.[1];
  if (code && code !== S.entry.code && S.manifest.files.some((f) => f.code === code)) {
    if (!confirm(`${file.name} looks like the ${langName(code).en} (${code}) file. Switch to that language and import it there?`)) return;
    await loadFile(code);
  }

  let applied = 0, skipped = 0;
  for (const im of doc.messages) {
    if (isObsolete(im)) continue;
    const r = S.byKey.get(im.key);
    if (!r?.editable) { if (im.forms.some((f) => f)) skipped++; continue; }
    const forms = Array.from({ length: r.orig.forms.length }, (_, i) => im.forms[i] ?? '');
    const st = { forms, unfinished: im.type === 'unfinished', comment: im.translatorcomment ?? '' };
    if (!sameState(st, r.cur)) { r.cur = st; r.touched = true; applied++; }
  }
  render();
  updateProgress();
  save();
  let msg = `Imported ${applied} string${applied === 1 ? '' : 's'} that differ from what you had.`;
  if (skipped) msg += ` ${skipped} strings in the file no longer exist in wfview and were skipped.`;
  toast(msg, 7000);
}

/* ---------- loading ---------- */

function populateLanguages() {
  const sel = $('lang');
  const items = S.manifest.files.map((f) => {
    const { en, native } = langName(f.code);
    const pct = f.total ? Math.round((f.finished / f.total) * 100) : 0;
    const name = native && native !== en ? `${native} — ${en}` : en;
    return { f, label: `${name} (${f.code}) · ${pct}% done`, sort: en };
  }).sort((a, b) => a.sort.localeCompare(b.sort) || a.f.code.localeCompare(b.f.code));
  sel.innerHTML = '<option value="">Choose a language…</option>' +
    items.map(({ f, label }) => `<option value="${esc(f.code)}">${esc(label)}</option>`).join('');
}

function populateContexts() {
  const counts = new Map();
  for (const r of S.rows) if (r.editable) counts.set(r.m.context, (counts.get(r.m.context) ?? 0) + 1);
  const sel = $('context-filter');
  sel.innerHTML = '<option value="">All contexts</option>' +
    [...counts].map(([c, n]) => `<option value="${esc(c)}">${esc(c)} (${n})</option>`).join('');
}

function renderFooter() {
  const up = S.manifest.upstream;
  const repo = `https://github.com/${up.repo}`;
  $('foot').innerHTML =
    `Strings from <a href="${esc(repo)}">${esc(up.repo)}</a> ${esc(up.ref)} @ ` +
    `<a href="${esc(`${repo}/commit/${up.sha}`)}"><code>${esc(up.sha.slice(0, 9))}</code></a>` +
    `${up.date ? `, ${esc(up.date.slice(0, 10))}` : ''}. ` +
    'Your edits are kept in this browser until you clear its data. Export to send them in. ' +
    (S.entry ? '<button type="button" class="link" id="discard">Discard my changes to this language</button>' : '');
  $('discard')?.addEventListener('click', () => {
    if (!S.rows.some(isChanged)) { toast('You have no changes to discard.'); return; }
    if (!confirm(`Discard all your changes to ${S.entry.file}? This cannot be undone.`)) return;
    for (const r of S.rows) { r.cur = clone(r.orig); r.touched = false; }
    save();
    render();
    updateProgress();
  });
}

async function loadFile(code) {
  flushSave();
  const entry = S.manifest.files.find((f) => f.code === code);
  if (!entry) return;
  $('loading').hidden = false;
  $('loading').textContent = `Loading ${entry.file}…`;
  $('grid').hidden = true;
  let text;
  try {
    const res = await fetch(`data/translations/${encodeURIComponent(entry.file)}?v=${S.manifest.upstream.sha.slice(0, 12)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    text = await res.text();
  } catch (err) {
    $('loading').textContent = `Could not load ${entry.file}: ${err.message}`;
    return;
  }
  S.entry = entry;
  S.doc = parseTs(text);
  S.plural = pluralInfo(code, detectPluralCount(S.doc));
  S.rows = S.doc.messages.map(makeRow);
  S.byKey = new Map(S.rows.map((r) => [r.m.key, r]));
  S.active = null;
  S.snapshot = null;
  restore();

  $('lang').value = code;
  if (location.hash.slice(1) !== code) history.replaceState(null, '', `#${code}`);
  document.title = `${langName(code).en} · wfview translations`;
  $('search').value = '';
  $('context-filter').value = '';
  populateContexts();
  $('filters').hidden = false;
  $('loading').hidden = true;
  render();
  updateProgress();
  renderFooter();
}

let toastTimer = 0;
function toast(msg, ms = 3500) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

async function main() {
  wireGrid();
  wireGlobalKeys();
  wireFilters();

  $('help-btn').addEventListener('click', () => $('help-dialog').showModal());
  $('export-btn').addEventListener('click', exportFile);
  $('import-btn').addEventListener('click', () => {
    if (!S.doc) { toast('Choose a language first.'); return; }
    $('import-file').click();
  });
  $('import-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) await importFile(file);
  });
  $('lang').addEventListener('change', (e) => { if (e.target.value) loadFile(e.target.value); });

  const credit = $('credit-name');
  credit.value = localStorage.getItem(`${STORE}credit`) ?? '';
  credit.addEventListener('input', () => {
    localStorage.setItem(`${STORE}credit`, credit.value);
    refreshExportDialog();
  });
  $('copy-summary').addEventListener('click', async () => {
    const ta = $('export-summary');
    try { await navigator.clipboard.writeText(ta.value); } catch { ta.select(); document.execCommand('copy'); }
    toast('Summary copied.');
  });

  window.addEventListener('pagehide', flushSave);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
  window.addEventListener('hashchange', () => {
    const code = location.hash.slice(1);
    if (code && code !== S.entry?.code) loadFile(code);
  });

  try {
    const res = await fetch('data/manifest.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    S.manifest = await res.json();
  } catch (err) {
    $('loading').textContent = `Could not load the list of translations: ${err.message}`;
    return;
  }
  populateLanguages();
  renderFooter();

  const wanted = location.hash.slice(1);
  if (S.manifest.files.some((f) => f.code === wanted)) {
    await loadFile(wanted);
  } else {
    $('loading').textContent = 'Choose a language at the top to start translating.';
    $('lang').focus();
  }
}

main();
