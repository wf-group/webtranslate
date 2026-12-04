# wfview web translator

A static web page for translating [wfview](https://github.com/wf-group/wfview)
without installing Qt Linguist. Translators pick a language and a section,
edit strings in a table, and export one Qt `.ts` file per section to email to
the maintainers.

You may access the online translator interface here: [https://wf-group.github.io/webtranslate/](https://wf-group.github.io/webtranslate/)

## For maintainers

### Sections

Strings are split into sections of roughly 10–130 strings, so a translator can
finish one in a sitting. Sections are groups of Qt contexts, defined in
`tools/sections.config.json`. The Settings dialog is split further, one section
per settings page, using the `// Page N: Title` comments in `qml/Settings.qml`.
A settings page added upstream becomes a new section at the next sync. A
context that isn't in the config goes to an "Other" section, and the sync
prints a warning.

### Receiving a translation

Translators send section files named `wfview_<lang>_<section>.ts`, e.g.
`wfview_de_settings_radio_access.ts`. Each is a complete, valid `.ts` file for
that section, opens in Linguist and compiles with `lrelease`. A comment at
the top records which file it belongs to and the wfview commit it was based on.

Merge them with `tools/merge_sections.py` (Python 3, standard library only),
run from your wfview checkout:

```sh
cd ~/src/wfview
python3 ~/src/webtranslate/tools/merge_sections.py --dry-run ~/Downloads/wfview_de_*.ts
python3 ~/src/webtranslate/tools/merge_sections.py ~/Downloads/wfview_de_*.ts
git diff translations/wfview_de.ts      # just the strings the translator changed
```

The merge is three-way, against the commit recorded in each file:

- strings the translator didn't change are skipped, so newer upstream work
  in the same section is kept
- strings changed only by the translator are applied
- strings changed both upstream and by the translator, differently, are
  reported as `CONFLICT` and left alone. Rerun with `--theirs` to take the
  translator's version. The exit status is 1 while conflicts remain.

If that commit isn't in your checkout (run `git fetch`), the script warns and
applies every string that differs from the current file. Options:
`-C <wfview dir>`, `--dry-run`, `--theirs`, `--base <sha>`, `-v` (list each
string). Files from several languages can be merged in one run.

How a section file maps to Linguist's states:

- **Done**: plain `<translation>` (finished)
- **Needs review**: `type="unfinished"`, still compiled by `lrelease` (but
  shown as unfinished in Linguist)
- **Translator note**: `<translatorcomment>`

### Updating the strings on the site

Go to **Actions → Sync translations from wfview → Run workflow**. Optionally
give a branch, tag or commit (the default is `main`). The workflow:

1. copies `translations/*.ts` from wfview (and reads `qml/Settings.qml` for its pages)
2. rebuilds `site/data/manifest.json` and `site/data/sections.json`
3. runs the tests
4. commits the result and redeploys the site

Translators' unsaved work survives a sync: edits are matched by string, not by
position.

### One-time GitHub setup

1. Push this repo to GitHub.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. **Settings → Actions → General → Workflow permissions: Read and write**
   (the sync workflow commits).
4. Optional: put a contact address in `site/config.js`. The export dialog then
   offers a pre-filled email.

## Keyboard

Clicking or tabbing into a box selects its text, so translators can type
straight over it.

| Key | Action |
| --- | --- |
| `Ctrl+Enter` | Mark done, go to the next string that needs work |
| `Enter` | Next box (line break if the original is multi-line) |
| `Shift+Enter` | Line break |
| `Tab` / `Shift+Tab` | Next / previous box |
| `Alt+↓` / `Alt+↑` | Next / previous string |
| `Ctrl+Shift+Enter` | Skip to the next string that needs work |
| `Alt+PgDn` / `Alt+PgUp` | Next / previous section |
| `Ctrl+B` | Copy the original text into the box |
| `Alt+R` | Switch between "Done" and "Needs review" |
| `Alt+M` | Jump to / back from the translator note |
| `Esc` | Undo changes to this string; again to leave the box |
| `/` | Search (`Enter` jumps to the first match) |
| `n`, `j`/`k`, `Enter` | (outside a box) next to-do, move, start editing |
| `Ctrl+S` | Export Section |
| `Ctrl+Shift+S` | Export All (choose which changed sections) |
| `?` | Shortcut help |

## Development

There's no build step. The site is the `site/` folder as-is.

```sh
python3 -m http.server -d site 8000     # then open http://localhost:8000
node --test 'tests/*.test.mjs'          # parser/writer/section tests against every .ts file
python3 -m unittest discover -s tests   # merge script tests (needs node and git)
node tools/build-manifest.mjs --source-dir ../wfview   # after changing translations or sections.config.json
```

- `site/lib/tsfile.js`: `.ts` reader/writer, shared by the page, tools and
  tests. Unchanged messages are copied through verbatim. Changed ones are
  written with Qt's escaping rules. The tests check that rewriting all ~34k
  upstream messages reproduces every file byte for byte.
- `site/lib/plural.js`: plural form counts and labels per language. The
  file's own form count takes priority.
- `site/lib/sections.js`: assigns each string to a section.
- `site/app.js`: the editor. Work in progress is autosaved to `localStorage`
  per language, so switching sections never loses anything.
- `tools/merge_sections.py`: the maintainer's merge tool. It has its own
  Python copy of the reader/writer, tested to produce identical output.

Known limits:

- Importing a `.ts` file (a section file or a whole one) applies every string
  that differs from the current upstream version. An old file can therefore
  undo newer upstream fixes to the same strings.
- Strings are placed in Settings pages by the line numbers stored in the `.ts`
  files. If `lupdate` hasn't been run since `Settings.qml` was edited, a few
  strings near a page boundary may land on the neighbouring page. This only
  affects grouping, never the merge.
- Strings removed from wfview (`vanished`/`obsolete`) are shown read-only, and
  only when you turn them on.
