"""Tests for tools/merge_sections.py.  Run: python3 -m unittest discover -s tests"""

import contextlib
import glob
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import merge_sections as M  # noqa: E402

TS_DIR = os.path.join(ROOT, "site", "data", "translations")
FILE = "wfview_de.ts"


def run(*cmd, cwd=None, inp=None):
    r = subprocess.run(cmd, cwd=cwd, input=inp, capture_output=True, text=True, encoding="utf-8")
    if r.returncode != 0:
        raise RuntimeError("%s failed:\n%s%s" % (" ".join(cmd), r.stdout, r.stderr))
    return r.stdout


class WriterTests(unittest.TestCase):
    def test_rewriting_every_message_reproduces_every_file(self):
        for path in sorted(glob.glob(os.path.join(TS_DIR, "*.ts"))):
            ts = M.read_ts(path)
            self.assertEqual(ts.serialize({m.key: m.state() for m in ts.messages}), ts.text, path)

    def test_escaping_matches_qt(self):
        self.assertEqual(M.escape("a&b<c>d\"e'f"), "a&amp;b&lt;c&gt;d&quot;e&apos;f")
        self.assertEqual(M.escape("x y　z"), "x&#xa0;y&#x3000;z")
        self.assertEqual(M.escape("bell\x07"), 'bell<byte value="x7"/>')
        for s in ("bell\x07", "a&b", "x y", "\U0001f642"):
            self.assertEqual(M.unescape(M.escape(s)), s)


class MergeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="merge-test-")
        self.repo = os.path.join(self.tmp, "wfview")
        self.out = os.path.join(self.tmp, "downloads")
        os.makedirs(os.path.join(self.repo, "translations"))
        os.makedirs(self.out)
        self.target = os.path.join(self.repo, "translations", FILE)
        shutil.copy(os.path.join(TS_DIR, FILE), self.target)
        run("git", "init", "-q", cwd=self.repo)
        run("git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", ".", cwd=self.repo)
        self.commit("base")
        self.base_sha = run("git", "rev-parse", "HEAD", cwd=self.repo).strip()
        self.base = M.read_ts(self.target)
        active = [m for m in self.base.messages if not m.obsolete and not m.numerus]
        # Strings from different contexts, so they land in different sections.
        self.picks = {}
        for m in active:
            if m.context not in {p.context for p in self.picks.values()}:
                self.picks[m.key] = m
            if len(self.picks) == 4:
                break

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def commit(self, msg):
        run("git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qam", msg,
            "--allow-empty", cwd=self.repo)

    def make_sections(self, changes, base=None):
        spec = {"ts": self.target, "file": FILE, "base": base or self.base_sha, "outDir": self.out,
                "changes": changes}
        ids = json.loads(run("node", os.path.join(ROOT, "tests", "make-sections.mjs"), inp=json.dumps(spec)))
        return [os.path.join(self.out, "wfview_de_%s.ts" % i) for i in ids]

    def merge(self, *args):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = M.main(["-C", self.repo, *args])
        return code, buf.getvalue()

    def edits(self):
        out = {}
        for i, (key, m) in enumerate(self.picks.items()):
            out[key] = {"forms": ["Übersetzt <%d> & 'q'\nZeile" % i], "unfinished": i == 1,
                        "comment": "note %d" % i if i == 2 else ""}
        return out

    def read(self):
        with open(self.target, encoding="utf-8", newline="") as f:
            return f.read()

    def test_clean_merge_equals_full_export(self):
        changes = self.edits()
        files = self.make_sections(changes)
        self.assertGreater(len(files), 1)
        with open(os.path.join(self.out, "expected.ts"), encoding="utf-8", newline="") as f:
            expected = f.read()
        code, out = self.merge(*files)
        self.assertEqual(code, 0, out)
        self.assertEqual(self.read(), expected)
        self.assertIn("updated 4 strings", out)

    def test_merging_twice_is_a_no_op(self):
        files = self.make_sections(self.edits())
        self.merge(*files)
        once = self.read()
        code, out = self.merge(*files)
        self.assertEqual(code, 0)
        self.assertEqual(self.read(), once)
        self.assertIn("no changes", out)

    def test_upstream_edits_to_untouched_strings_are_kept(self):
        changes = self.edits()
        files = self.make_sections(changes)
        # Upstream changes another string in the same section after the export.
        key0 = next(iter(changes))
        ctx = self.picks[key0].context
        other = next(m for m in self.base.messages
                     if m.context == ctx and m.key not in changes and not m.obsolete and not m.numerus)
        with open(self.target, "w", encoding="utf-8", newline="") as f:
            f.write(self.base.serialize({other.key: (["NEU upstream"], "", other.comment)}))
        self.commit("upstream edit")
        code, out = self.merge(*files)
        self.assertEqual(code, 0, out)
        after = M.read_ts(self.target)
        self.assertEqual(after.by_key[other.key].forms, ["NEU upstream"])
        self.assertEqual(after.by_key[key0].forms, changes[key0]["forms"])

    def test_conflicts_are_reported_and_skipped(self):
        changes = self.edits()
        files = self.make_sections(changes)
        key0 = next(iter(changes))
        m0 = self.base.by_key[key0]
        with open(self.target, "w", encoding="utf-8", newline="") as f:
            f.write(self.base.serialize({key0: (["Upstream anders"], "", m0.comment)}))
        self.commit("conflicting upstream edit")

        code, out = self.merge(*files)
        self.assertEqual(code, 1)
        self.assertIn("CONFLICT", out)
        after = M.read_ts(self.target)
        self.assertEqual(after.by_key[key0].forms, ["Upstream anders"])
        for key in list(changes)[1:]:
            self.assertEqual(after.by_key[key].forms, changes[key]["forms"])

        code, out = self.merge("--theirs", *files)
        self.assertEqual(code, 0, out)
        self.assertEqual(M.read_ts(self.target).by_key[key0].forms, changes[key0]["forms"])

    def test_missing_base_falls_back_to_two_way(self):
        changes = self.edits()
        files = self.make_sections(changes, base="0" * 40)
        code, out = self.merge(*files)
        self.assertEqual(code, 0, out)
        self.assertIn("not found here", out)
        after = M.read_ts(self.target)
        for key, ch in changes.items():
            self.assertEqual(after.by_key[key].forms, ch["forms"])

    def test_dry_run_writes_nothing(self):
        files = self.make_sections(self.edits())
        before = self.read()
        code, out = self.merge("--dry-run", *files)
        self.assertEqual(code, 0)
        self.assertIn("would update 4 strings", out)
        self.assertEqual(self.read(), before)

    def test_target_from_file_name_when_header_is_missing(self):
        files = self.make_sections(self.edits())
        renamed = []
        for path in files:
            with open(path, encoding="utf-8") as f:
                text = re.sub(r"<!-- webtranslate [^>]*-->\n", "", f.read())
            new = path[:-3] + " (1).ts"
            with open(new, "w", encoding="utf-8", newline="") as f:
                f.write(text)
            renamed.append(new)
        code, out = self.merge(*renamed)
        self.assertEqual(code, 0, out)
        self.assertIn("no base commit recorded", out)
        self.assertIn("updated 4 strings", out)


if __name__ == "__main__":
    unittest.main()
