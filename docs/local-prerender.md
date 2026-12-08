# Local `en/` `es/` `pt/` prerender

Pretty URLs such as `http://127.0.0.1:5500/es/` are static files on disk. They are **not** in git (see `.gitignore`). Production still prerenders on its own pipeline; this note is only for local servers.

## Command to reuse

```bash
npm run prerender
```

That runs `node scripts/prerender-i18n.mjs`. There is no second generator. Playwright already calls the same script when it starts its own static server (`playwright.config.js` `webServer`, unless `PLAYWRIGHT_BASE_URL` is set).

## When to run it

After changing home cards, copy, galleries, or `Home/index.html`, regenerate **before** validating Live Server on `/{lang}/`.

| Local URL | What you see if prerender is stale |
|---|---|
| Cursor rewrite, e.g. `http://127.0.0.1:8787/es/` | Current `Home/index.html` (rewrite). Can look up to date without regenerating. |
| VS Code Live Server, e.g. `http://127.0.0.1:5500/es/` | Last `es/index.html` on disk. Stale until `npm run prerender`. |

Then hard-refresh the browser (Cmd+Shift+R).

## Do not commit

- Do not add `en/`, `es/`, or `pt/` to the repository.
- Do not change Netlify redirects or how production builds locales in order to fix Live Server.

`npm run prerender` also rewrites `sitemap.xml`, `_redirects`, and `Home/i18n-catalog.js`. Leave those out of a commit unless they were an intentional catalog change.

## Check

```bash
grep -n 'home-featured-radisson\|radisson1.webp' es/index.html
```
