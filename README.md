# wfview web translator

A static web page for translating [wfview](https://github.com/wf-group/wfview)
without installing Qt Linguist. Translators pick a language, edit strings in a
table, and export a Qt `.ts` file to email to the maintainers.

## For maintainers

### Receiving a translation

Exported files keep their upstream name (e.g. `wfview_de.ts`) and differ from
the upstream file only in the strings the translator changed. They're written
in the same format `lupdate` uses, so the diff stays clean.

```sh
cp ~/Downloads/wfview_de.ts translations/
git diff translations/wfview_de.ts      # review just the changed strings
lrelease translations/wfview_de.ts      # or let the build do it
```

If upstream strings changed after the translator started, run `lupdate` as
usual. Translations of strings that still exist are kept.

How an exported file maps to Linguist's states:

- **Done**: plain `<translation>` (finished)
- **Needs review**: `type="unfinished"`, still compiled by `lrelease` (but
  shown as unfinished in Linguist)
- **Translator note**: `<translatorcomment>`

### Updating the strings on the site

Go to **Actions → Sync translations from wfview → Run workflow**. Optionally
give a branch, tag or commit (the default is `main`). The workflow:

1. copies `translations/*.ts` from wfview
2. rebuilds `site/data/manifest.json`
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
| `Ctrl+B` | Copy the original text into the box |
| `Alt+R` | Switch between "Done" and "Needs review" |
| `Alt+M` | Jump to / back from the translator note |
| `Esc` | Undo changes to this string; again to leave the box |
| `/` | Search (`Enter` jumps to the first match) |
| `n`, `j`/`k`, `Enter` | (outside a box) next to-do, move, start editing |
| `Ctrl+S` | Export |
| `?` | Shortcut help |

## Development

There's no build step. The site is the `site/` folder as-is.

```sh
python3 -m http.server -d site 8000     # then open http://localhost:8000
node --test 'tests/*.test.mjs'          # parser/writer tests against every .ts file
node tools/build-manifest.mjs           # after changing files in site/data/translations
```

- `site/lib/tsfile.js`: `.ts` reader/writer, shared by the page, tools and
  tests. Unchanged messages are copied through verbatim. Changed ones are
  written with Qt's escaping rules. The tests check that rewriting all ~34k
  upstream messages reproduces every file byte for byte.
- `site/lib/plural.js`: plural form counts and labels per language. The
  file's own form count takes priority.
- `site/app.js`: the editor. Work in progress is autosaved to `localStorage`.

Known limits:

- Importing a `.ts` file applies every string that differs from the current
  upstream version. An old file can therefore undo newer upstream fixes to
  the same strings.
- Strings removed from wfview (`vanished`/`obsolete`) are shown read-only, and
  only when you turn them on.
