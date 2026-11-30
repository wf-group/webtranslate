#!/usr/bin/env python3
"""Merge section files exported by the wfview web translator into wfview's .ts files.

Run it from (or point -C at) a wfview checkout:

    merge_sections.py ~/Downloads/wfview_de_*.ts
    merge_sections.py -C ~/src/wfview --dry-run ~/Downloads/wfview_de_settings_*.ts

Each section file names the translation it belongs to (wfview_de.ts) and the wfview
commit it was based on. With that commit available in the checkout, the merge is
three-way, per string:

  * translator left it as it was        -> skipped
  * wfview still has the base version   -> translator's version applied
  * wfview already has the same change  -> nothing to do
  * both changed it, differently        -> CONFLICT: reported and left alone
                                           (use --theirs to take the translator's)

If the base commit is missing (try `git fetch`), every string that differs from the
current file is applied, with a warning.

Strings that no longer exist in wfview are reported and skipped. Only the messages
that change are rewritten; the rest of each .ts file is left byte-for-byte as it was,
in the same format lupdate writes. Standard library only.
"""

import argparse
import os
import re
import subprocess
import sys
import unicodedata
from collections import defaultdict

SEP = "\x04"
NAMED = {"amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'"}

# ---------------------------------------------------------------------------
# .ts reading/writing (mirrors site/lib/tsfile.js and Qt's ts.cpp escaping)
# ---------------------------------------------------------------------------

_UNESCAPE_RE = re.compile(
    r'&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));|<byte\s+value="(x?)([0-9a-fA-F]+)"\s*/>'
)


def unescape(s):
    def rep(m):
        hx, dec, name, bx, bval = m.groups()
        if hx:
            return chr(int(hx, 16))
        if dec:
            return chr(int(dec))
        if name:
            return NAMED[name]
        return chr(int(bval, 16 if bx else 10))

    return _UNESCAPE_RE.sub(rep, s)


def escape(s):
    out = []
    for ch in s:
        if ch == '"':
            out.append("&quot;")
        elif ch == "&":
            out.append("&amp;")
        elif ch == ">":
            out.append("&gt;")
        elif ch == "<":
            out.append("&lt;")
        elif ch == "'":
            out.append("&apos;")
        else:
            c = ord(ch)
            is_space = c > 0x7F and (unicodedata.category(ch) in ("Zs", "Zl", "Zp") or c == 0x85)
            if (c < 0x20 or is_space) and c not in (0x0A, 0x09):
                out.append('<byte value="x%x"/>' % c if c <= 0x20 else "&#x%x;" % c)
            else:
                out.append(ch)
    return "".join(out)


_ATTR_RE = re.compile(r'([\w:-]+)\s*=\s*"([^"]*)"')
_BLOCK_RE = re.compile(r"<context>\s*<name>([\s\S]*?)</name>|<message\b([^>]*)>([\s\S]*?)</message>")
_TRANSLATION_RE = re.compile(r"<translation\b([^>]*?)(?:/>|>([\s\S]*?)</translation>)")
_TCOMMENT_RE = re.compile(r"<translatorcomment>[\s\S]*?</translatorcomment>")
_NUMERUS_RE = re.compile(r"<numerusform\b[^>]*?(?:/>|>([\s\S]*?)</numerusform>)")
_META_RE = re.compile(r"<!--\s*webtranslate\b([\s\S]*?)-->")


def _attrs(s):
    return {k: unescape(v) for k, v in _ATTR_RE.findall(s)}


def _child(body, tag):
    m = re.search(r"<%s>([\s\S]*?)</%s>" % (tag, tag), body)
    return unescape(m.group(1)) if m else None


class Message:
    __slots__ = ("key", "context", "source", "numerus", "type", "forms", "comment", "start", "end")

    @property
    def obsolete(self):
        return self.type in ("vanished", "obsolete")

    def state(self):
        return (tuple(self.forms), self.type, self.comment)

    def describe(self):
        src = self.source if len(self.source) <= 60 else self.source[:57] + "..."
        return "[%s] %r" % (self.context, src)


class TsFile:
    def __init__(self, text, name):
        self.text = text
        self.name = name
        ts = re.search(r"<TS\b([^>]*)>", text)
        if not ts:
            raise ValueError("%s: not a Qt .ts file (no <TS> element)" % name)
        self.language = _attrs(ts.group(1)).get("language", "")
        self.meta = {}
        note = _META_RE.search(text[: ts.start()])
        if note:
            self.meta = dict(re.findall(r"([\w-]+)=(\S+)", note.group(1)))
        self.messages = []
        self.by_key = {}
        seen = defaultdict(int)
        context = ""
        for m in _BLOCK_RE.finditer(text):
            if m.group(1) is not None:
                context = unescape(m.group(1))
                continue
            body = m.group(3)
            msg = Message()
            msg.context = context
            msg.numerus = _attrs(m.group(2)).get("numerus") == "yes"
            msg.source = _child(body, "source") or ""
            comment = _child(body, "comment") or ""
            key = context + SEP + msg.source + SEP + comment
            dup = seen[key]
            seen[key] += 1
            msg.key = key + (SEP + str(dup) if dup else "")
            t = _TRANSLATION_RE.search(body)
            msg.type = _attrs(t.group(1)).get("type", "") if t else ""
            inner = (t.group(2) or "") if t else ""
            if msg.numerus:
                msg.forms = [unescape(f or "") for f in _NUMERUS_RE.findall(inner)]
            else:
                msg.forms = [unescape(inner)]
            msg.comment = _child(body, "translatorcomment") or ""
            msg.start, msg.end = m.start(), m.end()
            self.messages.append(msg)
            self.by_key[msg.key] = msg

    def serialize(self, changes):
        """changes: {key: (forms, type, comment)} -> new file text."""
        out, pos = [], 0
        for msg in self.messages:
            ch = changes.get(msg.key)
            if ch is None:
                continue
            out.append(self.text[pos : msg.start])
            out.append(rewrite_message(self.text[msg.start : msg.end], msg, *ch))
            pos = msg.end
        out.append(self.text[pos:])
        return "".join(out)


def rewrite_message(block, msg, forms, type_, comment):
    el = "<translation" + (' type="%s"' % type_ if type_ else "")
    if msg.numerus:
        el += ">"
        for f in forms or [""]:
            el += "\n            <numerusform>%s</numerusform>" % escape(f)
        el += "\n        </translation>"
    else:
        el += ">" + escape(forms[0] if forms else "") + "</translation>"
    out = _TRANSLATION_RE.sub(lambda _: el, block, count=1)

    if comment != msg.comment:
        tc = "<translatorcomment>%s</translatorcomment>" % escape(comment)
        if _TCOMMENT_RE.search(out):
            if comment:
                out = _TCOMMENT_RE.sub(lambda _: tc, out, count=1)
            else:
                out = re.sub(r"\n[ \t]*" + _TCOMMENT_RE.pattern, "", out, count=1)
        elif comment:
            out = re.sub(r"(\n[ \t]*)<translation\b", lambda m: m.group(1) + tc + m.group(0), out, count=1)
    return out


def read_ts(path):
    with open(path, encoding="utf-8", newline="") as f:
        return TsFile(f.read(), path)


# ---------------------------------------------------------------------------
# merging
# ---------------------------------------------------------------------------


def git(repo, *args):
    return subprocess.run(["git", "-C", repo, *args], capture_output=True, text=True, encoding="utf-8")


def target_for(path, section, translations_dir):
    """Name of the wfview .ts file a section file belongs to."""
    target = section.meta.get("file")
    if target:
        return os.path.basename(target)
    # Older/hand-renamed files: longest wfview_<code> prefix that exists.
    base = os.path.basename(path)
    candidates = sorted(
        (f for f in os.listdir(translations_dir) if re.fullmatch(r"wfview_.+\.ts", f)),
        key=len,
        reverse=True,
    )
    for f in candidates:
        stem = f[:-3]
        if base == f or base.startswith(stem + "_") or base.startswith(stem + " "):
            return f
    return None


def fmt(state):
    forms, type_, comment = state
    text = " | ".join(forms) if len(forms) > 1 else (forms[0] if forms else "")
    if len(text) > 70:
        text = text[:67] + "..."
    extra = []
    if type_:
        extra.append(type_)
    if comment:
        extra.append("note: %r" % comment)
    return "%r%s" % (text, " (%s)" % ", ".join(extra) if extra else "")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("files", nargs="+", help="section .ts files exported by the web translator")
    ap.add_argument("-C", "--wfview", default=".", help="wfview checkout (default: current directory)")
    ap.add_argument("--base", help="override the base commit recorded in the files")
    ap.add_argument("--theirs", action="store_true", help="on conflict, take the translator's version")
    ap.add_argument("-n", "--dry-run", action="store_true", help="report what would change; write nothing")
    ap.add_argument("-v", "--verbose", action="store_true", help="list every applied string")
    args = ap.parse_args(argv)

    tdir = os.path.join(args.wfview, "translations")
    if not os.path.isdir(tdir):
        ap.error("%s has no translations/ directory; use -C to point at your wfview checkout" % args.wfview)

    # Group section files by target translation.
    groups = defaultdict(list)
    for path in args.files:
        try:
            section = read_ts(path)
        except (OSError, ValueError) as e:
            print("error: %s" % e, file=sys.stderr)
            return 2
        target = target_for(path, section, tdir)
        if not target or not os.path.exists(os.path.join(tdir, target)):
            print("error: %s: can't tell which translations/wfview_*.ts it belongs to" % path, file=sys.stderr)
            return 2
        groups[target].append((path, section))

    base_cache = {}

    def base_for(sha, target):
        if not sha:
            return None
        if (sha, target) not in base_cache:
            r = git(args.wfview, "show", "%s:translations/%s" % (sha, target))
            base_cache[(sha, target)] = TsFile(r.stdout, "%s@%s" % (target, sha[:9])) if r.returncode == 0 else None
        return base_cache[(sha, target)]

    total_conflicts = 0
    for target, sections in sorted(groups.items()):
        tpath = os.path.join(tdir, target)
        current = read_ts(tpath)
        changes = {}
        claimed = {}
        print("%s" % tpath)
        for path, section in sections:
            sha = args.base or section.meta.get("base")
            base = base_for(sha, target)
            label = os.path.basename(path)
            if base is None:
                why = "no base commit recorded" if not sha else "base commit %s not found here (try git fetch)" % sha[:9]
                print("  %s: warning: %s; applying every string that differs from the current file" % (label, why))

            applied = same = untouched = 0
            conflicts, missing = [], []
            for msg in section.messages:
                if msg.obsolete:
                    continue
                cur = current.by_key.get(msg.key)
                if cur is None or cur.obsolete:
                    if base is None or msg.key not in base.by_key or msg.state() != base.by_key[msg.key].state():
                        missing.append(msg)
                    continue
                theirs = msg.state()
                ours = changes.get(msg.key, cur.state())
                if base is not None and msg.key in base.by_key:
                    b = base.by_key[msg.key].state()
                    if theirs == b:
                        untouched += 1
                        continue
                    if ours != b and ours != theirs:
                        conflicts.append((msg, b, ours, theirs))
                        if not args.theirs:
                            continue
                if theirs == ours:
                    same += 1
                    continue
                if msg.key in claimed and claimed[msg.key] != label:
                    print("  %s: warning: %s also changed by %s; using this file's version"
                          % (label, msg.describe(), claimed[msg.key]))
                claimed[msg.key] = label
                changes[msg.key] = theirs
                applied += 1
                if args.verbose:
                    print("    + %s -> %s" % (msg.describe(), fmt(theirs)))

            parts = ["%d applied" % applied]
            if same:
                parts.append("%d already present" % same)
            if base is not None:
                parts.append("%d not touched by translator" % untouched)
            if conflicts:
                parts.append("%d conflict%s%s" % (len(conflicts), "" if len(conflicts) == 1 else "s",
                                                  " (took translator's)" if args.theirs else " (skipped)"))
            if missing:
                parts.append("%d no longer in wfview" % len(missing))
            print("  %s: %s" % (label, ", ".join(parts)))
            for msg, b, ours, theirs in conflicts:
                print("    CONFLICT %s" % msg.describe())
                print("      base:       %s" % fmt(b))
                print("      wfview now: %s" % fmt(ours))
                print("      translator: %s" % fmt(theirs))
            for msg in missing:
                print("    gone: %s" % msg.describe())
            total_conflicts += 0 if args.theirs else len(conflicts)

        if changes and not args.dry_run:
            with open(tpath, "w", encoding="utf-8", newline="") as f:
                f.write(current.serialize(changes))
        if changes:
            print("  => %s %d string%s in %s\n" % ("would update" if args.dry_run else "updated", len(changes),
                                                   "" if len(changes) == 1 else "s", target))
        else:
            print("  => no changes to %s\n" % target)

    if total_conflicts:
        print("%d conflict%s left for you to resolve (rerun with --theirs to take the translator's version)."
              % (total_conflicts, "" if total_conflicts == 1 else "s"))
    if not args.dry_run:
        print("Next: review with `git diff translations/`, then build (lrelease runs as part of it).")
    return 1 if total_conflicts else 0


if __name__ == "__main__":
    sys.exit(main())
