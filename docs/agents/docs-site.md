# The documentation site

## The documentation site is the demo vault

`https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/` is built from `demo-vault/` by `npm run docs:build` (`buildPluginDocsSite` from `@mnaoumov/obsidian-dev-toolkit/docs-site/plugin-docs-site`, configured in `scripts/docs-site-config.ts`), and deployed by `.github/workflows/build-pages.yml` on each release or a dispatch on `main`. A numbered vault-root note becomes `guides/<slug>/` with its number dropped (`01 Renaming a note.md` is `guides/renaming-a-note/`), `00 Start.md` is the home page, and other notes are pages under `vault/`. Renaming a numbered note therefore moves its URL, which the README links to. The generated pages under `docs/src/content/docs/` are gitignored. `docs/plugin-api.md` and `docs/other-plugins.md` sit outside `docs/src` and are not on the site; the README links them on `GitHub`.

`Notes/Illustrated note.md`, `Notes/Shares the picture.md` and `Notes/Framed picture.md` carry `obsidian-dev-toolkit: docs-site: publish: false`, because `@mnaoumov/obsidian-dev-toolkit` 14.2.0 emits their relative `picture.png` embed as a page-relative path, which fails `astro build` (`ImageNotFound`) or the site's link check. The toolkit's `main` fixes the embed (`1beb3be`); drop the three flags once a release carries it.
