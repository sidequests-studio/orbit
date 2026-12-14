# Bundled emoji data

The app bundles 3,963 fully qualified Unicode Emoji 18.0 sequences in `public/emoji-catalog.json`. The composer and reaction picker search names, descriptions, and aliases and offer category and skin-tone filters. The full catalog is served by the Orbit host and cached with the browser shell for offline use. A small built-in common set remains available if the catalog cannot be downloaded, with an explicit retry control.

These are Unicode characters rendered by the computer’s fonts. The app does not include Discord artwork or GitHub’s emoji artwork. Some newer sequences may appear as boxes or separate symbols on older Windows/font versions.

Sources and licenses:

- [Unicode Emoji 18.0 test data](https://www.unicode.org/Public/18.0.0/emoji/emoji-test.txt), covered by the Unicode License v3 (its text is in `scripts/third-party-extras.txt`, shipped in `third-party-notices.txt`).
- Compatible aliases and search tags from [GitHub gemoji](https://github.com/github/gemoji), pinned to commit `ee6e06c648e85d601756b573d356327d4e51031d`, covered by the MIT license (its text is in `scripts/third-party-extras.txt`). Its older aliases supplement the current Unicode list.

`pnpm emojis:generate` recreates the catalog from pinned source URLs. SHA-256 checks in `scripts/generate-emoji-data.mjs` reject changed inputs before writing data or license files. For offline regeneration, supply its `--unicode`, `--gemoji`, `--unicode-license`, and `--gemoji-license` paths to the matching downloaded inputs. Regeneration is a development step; normal app use does not contact these sources.
