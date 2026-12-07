# CORS Docs Generator

Builds **[docs.cors.gmbh](https://docs.cors.gmbh)**, the documentation of the Pimcore bundles by CORS GmbH,
and deploys it to a Cloudflare Worker (static assets only).

It works like the CoreShop docs generator: the bundles keep their documentation in their own repositories
(`README.md` plus an optional `docs/` folder), and this repository collects it into one
[Docusaurus 3](https://docusaurus.io) site.

## How it works

1. [`bundles.json`](bundles.json) lists every bundle: repository, display name, URL slug, category
   (`commercial` or `open-source`), composer package, repository visibility, description and per-bundle options.
   It is the only list — the collect script, the sidebar and the homepage all read it.
2. [`scripts/collect-docs.mjs`](scripts/collect-docs.mjs) clones each bundle at its branch (`2026.x`) into `tmp/`
   and writes `docs/<slug>/`:
   - `README.md` becomes the bundle's start page (`index.md`): the CORS banner and the repository title are
     dropped, the display name becomes the title, and a notice is added (commercial: CORS License, contact
     office@cors.gmbh; open source: MIT, link to GitHub if the repository is public).
   - `docs/**` is copied as is, minus the bundle's `exclude` globs. `*.de.md` files are skipped (English only
     for now), `*.en.md` files lose the `.en`, a `docs/README.md` becomes `overview.md`.
   - `include` entries copy further repository files in (e.g. `SETUP.md`, `plugin/README.md`).
   - `CHANGELOG.md`, if present, becomes `changelog.md` at the end of the bundle's sidebar.
   - Sections whose heading is listed in `stripSections` (global, plus per bundle) are removed — by default
     the "Development" sections describing each repository's dev harness.
   - GitHub alerts (`> [!NOTE]`) become Docusaurus admonitions.
   - Links are rewritten (see below).
3. Docusaurus builds `build/`, and Cloudflare Workers Builds deploys it as the Worker `cors-docs` ([`wrangler.jsonc`](wrangler.jsonc)).

### Link rewriting

| Link in the source | Becomes |
| --- | --- |
| A page or image that is collected (`docs/x.md`, `./docs/images/a.png`, `../README.md`) | Relative link to the collected file |
| An image outside `docs/` (e.g. `assets/x.png`) | Copied to `docs/<slug>/_repo/…` and linked |
| `<img src="…">` in raw HTML | Copied to `generated-static/bundle-assets/<slug>/…`, linked absolutely |
| Any other repository file (`LICENSE`, `src/…`, an excluded dev note) | GitHub URL if the repository is public, otherwise plain text (it would 404 for readers) |
| `https://github.com/cors-gmbh/<bundle repo>` (or a collected file in it) | The bundle's page on this site; plain text if it is the page's own private repository |
| A link to a German translation that is not published | Removed (language switcher lines are dropped) |
| An in-page link to a stripped section | Plain text |
| A relative link whose target does not exist | Plain text, with a warning |

Code blocks and inline code are never touched. Markdown files are parsed as CommonMark (`markdown.format: 'detect'`),
so READMEs with `{` or `<` don't need to be valid MDX. The build fails on broken links (`onBrokenLinks: 'throw'`).

## Adding a bundle

1. Add an entry to `bundles.json`:

   ```json
   {
     "repo": "pimcore-example",
     "name": "Example",
     "slug": "example",
     "category": "commercial",
     "composer": "cors/pimcore-example",
     "visibility": "private",
     "website": "https://www.cors.gmbh/bundle-example",
     "description": "One sentence for the homepage and the page description.",
     "exclude": ["running-the-tests.md"],
     "include": [{ "from": "SETUP.md", "to": "setup.md" }],
     "stripSections": ["Studio frontend"]
   }
   ```

   `repo`, `name`, `slug`, `category`, `visibility` and `description` are required; `branch` overrides the global
   branch; `website` (product page) is optional. Don't use the slug `search`, the search page lives there.
   `"enabled": false` keeps a bundle configured but leaves it off the site.
2. Make sure the token in `DOCS_GENERATOR_ACCESS_TOKEN` can read the repository.
3. Optionally let the bundle trigger a rebuild when its docs change, e.g. in a workflow of the bundle:

   ```bash
   gh api repos/cors-gmbh/docs-generator/dispatches -f event_type=docs-update
   ```

   (needs a token with access to this repository). Otherwise the site rebuilds every 4 hours.

## Local build

Requires Node 22 and an authenticated [`gh`](https://cli.github.com) with read access to the bundle repositories.

```bash
npm ci
npm run build                   # collect (clone into tmp/, write docs/) + static site in build/
npm run serve                   # http://localhost:3000
```

- `npm run build:site` only rebuilds the site from the existing `docs/`, without collecting again.
- `npm run collect` only collects; `npm run collect -- --skip-fetch` reuses the clones in `tmp/`.
- `npm run collect -- --only drive,etim` collects only some bundles (the sidebar and homepage adapt).
- `npm start` runs the dev server with hot reload.
- `npm run deploy:dry-run` validates the wrangler configuration without deploying.

`docs/`, `generated-static/`, `tmp/` and `build/` are generated and not committed.

## Deployment

The Worker `cors-docs` is connected to this repository with
[Cloudflare Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/): Cloudflare pulls, builds and
deploys on every push to `main`. Settings under *Workers & Pages → cors-docs → Settings → Builds*:

| Setting | Value |
| --- | --- |
| Git repository | `cors-gmbh/docs-generator`, branch `main` |
| Build command | `npm run build` (collect + Docusaurus build; Workers Builds runs `npm ci` before it). `npm run build:ci` is an alias. |
| Deploy command | `npx wrangler deploy` |
| Root directory | `/` |
| Build variable (secret) | `DOCS_GENERATOR_ACCESS_TOKEN`: GitHub token (fine-grained: *Contents: read* on all bundle repositories) used to clone them, including the private ones |

Node comes from [`.node-version`](.node-version).

A push to this repository is not the only reason to rebuild: the bundle docs live in the bundle repositories.
[`.github/workflows/trigger-rebuild.yml`](.github/workflows/trigger-rebuild.yml) therefore calls a Workers Builds
[deploy hook](https://developers.cloudflare.com/workers/ci-cd/builds/deploy-hooks/) for branch `main` every 4 hours,
manually, and on a `repository_dispatch` of type `docs-update`, which a bundle repository can send with:

```bash
gh api repos/cors-gmbh/docs-generator/dispatches -f event_type=docs-update
```

The hook URL is stored as the repository secret `CLOUDFLARE_DEPLOY_HOOK` (create it under *Settings → Builds →
Deploy Hooks*; the URL itself is the credential, so keep it out of the code).

The site is public on purpose, although many bundle repositories are private: only the README, `docs/`
and configured `include` files are published; links to other files of private repositories are turned into plain text.

### Custom domain docs.cors.gmbh

Until then the site is served at `https://cors-docs.<account-subdomain>.workers.dev`. To attach the domain
(the `cors.gmbh` zone must be on the same Cloudflare account):

1. In `wrangler.jsonc`, uncomment the `routes` entry
   (`{ "pattern": "docs.cors.gmbh", "custom_domain": true }`). Wrangler then creates the DNS record and certificate
   on the next build. Alternatively add it in the dashboard under *Workers & Pages → cors-docs → Settings →
   Domains & Routes → Add → Custom domain*.
2. Optionally set `"workers_dev": false` to switch off the workers.dev URL.
3. `url` in `docusaurus.config.js` is already `https://docs.cors.gmbh` (sitemap, canonical URLs).

## Versions

Only `2026.x` is published. The docs plugin is set up like on docs.coreshop.com (`lastVersion: 'current'`, the
current version labelled with the branch), so an older line can be added later the same way CoreShop does it:
collect it into `versioned_docs/version-<x>/` with a `versioned_sidebars/version-<x>-sidebars.json` and list it in
`versions.json`, add it under `versions` in `docusaurus.config.js` and enable the `docsVersionDropdown` navbar item.
