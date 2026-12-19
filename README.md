# Cat & Cook

A personal vegan recipe box that lives in a git repository. Save a link from YouTube, a recipe
blog, or a reel; a GitHub Action fetches the details, commits a JSON file, rebuilds the static
site, and deploys it to GitHub Pages.

No database, no npm dependencies, no hosted backend. The repository is the database.

## Adding a recipe

1. Open the repository on GitHub.
2. Go to **Actions** -> **Add recipe** -> **Run workflow**.
3. Paste the link. Optionally add a title and comma-separated tags.
4. Run it.

The workflow:

1. Fetches metadata. YouTube and TikTok use their public oEmbed endpoints, recipe sites are read
   through OpenGraph tags and `schema.org/Recipe` JSON-LD, so ingredients, steps, yield, and time
   are captured when the site publishes them. Pages in any language work; the character set is
   read from the response headers/meta tag and the language is stored in the recipe JSON. If the
   HTML is blocked by Cloudflare on a WordPress site, the script falls back to the site's public
   `wp-json` REST API (including Receiteria's ACF fields for ingredients and steps).
2. Downloads the thumbnail into `assets/img/` so it does not rot.
3. Writes or updates `recipes/<date>-<slug>.json`.
4. Commits and pushes the change.
5. Rebuilds `dist/` and deploys it to GitHub Pages.

Saving the same link again updates that recipe instead of duplicating it.

## One-time setup

1. Push this repository to GitHub (default branch `main`; change `branches:` in
   `.github/workflows/pages.yml` if yours differs).
2. In **Settings** -> **Pages** -> **Build and deployment**, set **Source** to **GitHub Actions**.
3. That is it. Run **Add recipe** once, or trigger **Build site** manually.

Deployment needs the workflow permissions already declared in the YAML (`contents: write`,
`pages: write`, `id-token: write`). If your organization restricts workflow token permissions,
raise them under **Settings** -> **Actions** -> **General**.

If the repository has branch protection on `main`, the action's push may be rejected; allow the
GitHub Actions bot to push, or add the recipe locally and push yourself.

## Local use

Requires Node 18 or newer. There is nothing to install.

```sh
# Build dist/ from recipes/*.json
npm run build

# Preview at http://localhost:8000
python3 -m http.server 8000 -d dist

# Add a link directly
node scripts/add-recipe.mjs \
  --url 'https://www.youtube.com/watch?v=...' \
  --tags 'dinner, tofu'
```

`--title` overrides the fetched title. Use it when a source blocks bots (some Instagram posts and
Cloudflare-protected blogs return no metadata); the link is still saved, it just gets a generic
title.

## Data format

One JSON file per recipe, named after its page slug:

```json
{
  "url": "https://example.com/vegan-chili",
  "title": "Vegan Chili",
  "source": "website",
  "site": "Example Kitchen",
  "author": "",
  "lang": "en-US",
  "added": "2026-12-12",
  "time": "1 hr",
  "yield": "4 servings",
  "tags": ["chili", "batch cooking"],
  "image": "assets/img/2026-12-12-vegan-chili.jpg",
  "description": "A short description.",
  "ingredients": ["1 onion", "2 tbsp olive oil"],
  "steps": ["Cook the onion.", "Simmer until thick."]
}
```

`source` is `youtube`, `website`, or `reel`. Empty fields can be omitted. Edit a file by hand and
push: the site rebuilds on every push to `main`.

## Layout

```
recipes/              one JSON file per saved link (the database)
assets/img/           cached thumbnails
assets/site.css       styles
assets/app.js         search and source/tag filtering on the index
build.mjs             generates dist/ (index page plus one page per recipe)
scripts/add-recipe.mjs metadata fetcher / JSON writer
.github/workflows/    add-recipe.yml (dispatch + commit + deploy), pages.yml (push + deploy)
```

## Notes

- Recipes are stored and shown in their original language. `lang` (for example `pt-BR`) is taken
  from the JSON-LD `inLanguage`, the page's `<html lang>`, or `og:locale`, and is applied to the
  recipe content so the browser hyphenates and reads it correctly. Search is accent-insensitive:
  `fuba` and `acucar` find `fubá` and `açúcar`.
- WordPress sites behind a Cloudflare challenge (such as Receiteria) are read through `wp-json`:
  the script discovers post types via `/wp-json/wp/v2/types`, fetches the item by slug, and reads
  Yoast/OG metadata, `content.rendered`, and Receiteria's ACF recipe fields. ACF field names are
  site-specific and live in `wordpressItemMeta()` in `scripts/add-recipe.mjs`.
- Cloudflare challenges vary by GitHub runner IP, so those REST requests are tried on both the
  www and bare host, and if both are blocked they are fetched through the `r.jina.ai` reader as a
  last resort. Every failed attempt is logged with its status code in the Action log.
- Recipe pages are plain HTML. Video recipes embed the YouTube player (privacy-enhanced domain);
  everything else links to the original.
- Ingredients have checkboxes for cooking, and detail pages have print styles.
- `dist/` is generated and git-ignored.
- Metadata fetches happen from GitHub's runners. Sites that block datacenter traffic simply yield
  a bare bookmark; pass a title and tags in that case.
