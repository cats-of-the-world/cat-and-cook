#!/usr/bin/env node
/**
 * Builds the static recipe box into dist/.
 * No dependencies, no client framework: index.html + one page per recipe.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DIST = join(ROOT, 'dist');
const RECIPES_DIR = join(ROOT, 'recipes');
const ASSETS_DIR = join(ROOT, 'assets');

const SOURCE_LABELS = { youtube: 'YouTube', website: 'Website', reel: 'Reel' };
const SOURCE_ORDER = ['youtube', 'website', 'reel'];
const REPOSITORY =
  process.env.GITHUB_REPOSITORY && /^[\w.-]+\/[\w.-]+$/.test(process.env.GITHUB_REPOSITORY)
    ? process.env.GITHUB_REPOSITORY
    : '';
const ADD_URL = REPOSITORY
  ? `https://github.com/${REPOSITORY}/actions/workflows/add-recipe.yml`
  : '';

const FAVICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23b0452a'/%3E%3Ctext x='32' y='46' font-family='Georgia,serif' font-size='40' fill='%23fff8f0' text-anchor='middle'%3E%26%3C/text%3E%3C/svg%3E";

const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function safeLink(url) {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? escapeHtml(parsed.href) : '';
  } catch {
    return '';
  }
}

function loadRecipes() {
  if (!existsSync(RECIPES_DIR)) return [];
  const recipes = [];
  for (const file of readdirSync(RECIPES_DIR).filter((name) => name.endsWith('.json')).sort()) {
    const slug = file.replace(/\.json$/, '');
    try {
      const data = JSON.parse(readFileSync(join(RECIPES_DIR, file), 'utf8'));
      const url = String(data.url || '').trim();
      const title = String(data.title || '').trim();
      const parsed = new URL(url);
      if (!/^https?:$/.test(parsed.protocol) || !title) throw new Error('missing url or title');

      recipes.push({
        ...data,
        slug,
        url: parsed.href,
        title,
        source: SOURCE_LABELS[data.source] ? data.source : 'website',
        tags: uniqueTags(data.tags),
        ingredients: toLines(data.ingredients),
        steps: toLines(data.steps),
        description: String(data.description || '').trim(),
        site: String(data.site || '').trim(),
        author: String(data.author || '').trim(),
        lang: normalizeLang(data.lang),
        image: String(data.image || '').trim(),
        added: String(data.added || '').trim(),
      });
    } catch (error) {
      console.warn(`Skipping recipes/${file}: ${error.message}`);
    }
  }
  return recipes.sort(
    (a, b) => b.added.localeCompare(a.added) || a.title.localeCompare(b.title, 'en'),
  );
}

function uniqueTags(value) {
  const seen = new Set();
  const tags = [];
  for (const tag of Array.isArray(value) ? value : []) {
    const normalized = String(tag).replace(/\s+/g, ' ').trim().toLowerCase();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    tags.push(normalized);
  }
  return tags;
}

function toLines(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item).replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function foldText(value) {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function normalizeLang(value) {
  const tag = String(value || '').trim().replace(/_/g, '-').toLowerCase();
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(tag)) return '';
  return tag.replace(/-([a-z]{2}|\d{3})(?=-|$)/g, (_, part) => `-${part.toUpperCase()}`);
}

function snippet(value, max) {
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max).replace(/\s+\S*$/, '')}...`;
}

function dateLabel(value) {
  if (!value) return '';
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function imageSource(recipe, prefix) {
  if (recipe.image.startsWith('assets/')) return `${prefix}${recipe.image}`;
  if (/^https?:\/\//i.test(recipe.image)) return recipe.image;
  return '';
}

function youtubeId(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.replace(/^www\./, '') === 'youtu.be') {
      return parsed.pathname.split('/').filter(Boolean)[0] || '';
    }
    return parsed.searchParams.get('v') || '';
  } catch {
    return '';
  }
}

function badge(recipe) {
  return `<span class="badge badge-${recipe.source}">${SOURCE_LABELS[recipe.source]}</span>`;
}

function searchText(recipe) {
  return foldText(
    [
      recipe.title,
      recipe.description,
      recipe.author,
      recipe.site,
      hostOf(recipe.url),
      ...recipe.tags,
      ...recipe.ingredients,
      ...recipe.steps,
    ].join(' '),
  ).replace(/\s+/g, ' ');
}

function tagStats(recipes) {
  const stats = new Map();
  for (const recipe of recipes) {
    for (const tag of recipe.tags) {
      stats.set(tag, (stats.get(tag) || 0) + 1);
    }
  }
  return [...stats.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'));
}

function card(recipe) {
  const href = `r/${recipe.slug}.html`;
  const image = imageSource(recipe, '');
  const media = `<a class="card-media${image ? '' : ' placeholder'}" href="${escapeHtml(href)}" tabindex="-1" aria-hidden="true">${
    image
      ? `<img src="${escapeHtml(image)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
      : ''
  }${badge(recipe)}</a>`;

  const tags = recipe.tags
    .slice(0, 3)
    .map((tag) => `<li class="tag">${escapeHtml(tag)}</li>`)
    .join('');
  const platform = ['YouTube', 'Instagram', 'TikTok'].includes(recipe.site);
  const byline = platform ? recipe.author : recipe.site || hostOf(recipe.url);
  const meta = [byline, dateLabel(recipe.added)]
    .filter(Boolean)
    .map(escapeHtml)
    .join(' &middot; ');
  const description = recipe.description
    ? `<p class="card-desc">${escapeHtml(snippet(recipe.description, 170))}</p>`
    : '';
  const searchable = searchText(recipe);
  const tagsAttr = recipe.tags.map((tag) => tag.replaceAll('|', '/')).join('|');
  const langAttr = recipe.lang ? ` lang="${escapeHtml(recipe.lang)}"` : '';

  return `<article class="card"${langAttr} data-source="${escapeHtml(recipe.source)}" data-tags="${escapeHtml(tagsAttr)}" data-search="${escapeHtml(searchable)}">
  ${media}
  <div class="card-body">
    <h2 class="card-title"><a href="${escapeHtml(href)}">${escapeHtml(recipe.title)}</a></h2>
    ${description}
    ${tags ? `<ul class="tags">${tags}</ul>` : ''}
    <p class="card-meta">${meta}</p>
  </div>
</article>`;
}

function toolbar(recipes) {
  const sources = SOURCE_ORDER.filter((source) =>
    recipes.some((recipe) => recipe.source === source),
  );
  const chips = [
    `<button type="button" class="chip" data-source-filter="all" aria-pressed="true">All</button>`,
    ...sources.map(
      (source) =>
        `<button type="button" class="chip" data-source-filter="${source}" aria-pressed="false">${SOURCE_LABELS[source]}</button>`,
    ),
  ].join('\n        ');
  const tags = tagStats(recipes).slice(0, 60);
  const options = tags
    .map(
      ([tag, count]) =>
        `<option value="${escapeHtml(tag)}">${escapeHtml(tag)} (${count})</option>`,
    )
    .join('\n          ');
  const total = recipes.length;

  return `<div class="toolbar">
    <label class="search">
      <span class="sr-only">Search recipes</span>
      <input id="search" type="search" placeholder="Search recipes, ingredients, tags..." autocomplete="off">
    </label>
    <div class="chips" role="group" aria-label="Filter by source">
      ${chips}
    </div>
    ${
      tags.length
        ? `<label class="tag-filter">Tag
      <select id="tag-filter">
        <option value="">All tags</option>
          ${options}
      </select>
    </label>`
        : ''
    }
    <p class="count" id="result-count">${total} recipe${total === 1 ? '' : 's'}</p>
  </div>`;
}

function header() {
  return `<header class="site-header">
  <div class="wrap header-inner">
    <a class="wordmark" href="index.html">Cat <span>&amp;</span> Cook</a>
    <p class="tagline">a vegan recipe box</p>
    ${ADD_URL ? `<a class="btn add-btn" href="${escapeHtml(ADD_URL)}" target="_blank" rel="noopener">Add a recipe</a>` : ''}
  </div>
</header>`;
}

function detailHeader() {
  return `<header class="site-header">
  <div class="wrap header-inner">
    <a class="wordmark" href="../index.html">Cat <span>&amp;</span> Cook</a>
    <a class="back" href="../index.html">All recipes</a>
  </div>
</header>`;
}

function layout({ title, description, prefix, body, script = false }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="icon" href="${escapeHtml(FAVICON)}">
<link rel="stylesheet" href="${prefix}assets/site.css">
${script ? `<script src="${prefix}assets/app.js" defer></script>` : ''}
</head>
<body>
${body}
</body>
</html>
`;
}

function indexPage(recipes) {
  const intro = `<section class="intro">
    <h1>Saved recipes</h1>
    <p class="lede">A running collection of vegan recipes found in the wild: videos, food blogs, reels.</p>
  </section>`;

  const empty = `<section class="empty">
    <h2>The box is empty</h2>
    <p>Add a link from YouTube, a recipe site, or a reel. The action pulls the details, saves them to this repo, and rebuilds the page.</p>
    ${ADD_URL ? `<a class="btn" href="${escapeHtml(ADD_URL)}" target="_blank" rel="noopener">Add the first recipe</a>` : ''}
  </section>`;

  const content = recipes.length
    ? `${toolbar(recipes)}
  <section class="grid">
${recipes.map(card).join('\n')}
  </section>
  <p class="no-results" id="no-results" hidden>No recipes match those filters.</p>`
    : empty;

  const body = `${header()}
<main class="wrap">
  ${intro}
  ${content}
</main>
<footer class="site-footer wrap">
  <p>Recipes live in this repository.${
    REPOSITORY
      ? ` <a href="https://github.com/${escapeHtml(REPOSITORY)}" target="_blank" rel="noopener">Source on GitHub</a>.`
      : ''
  }</p>
</footer>`;

  return layout({
    title: 'Cat & Cook - vegan recipe box',
    description: 'A personal collection of vegan recipes saved from YouTube, recipe sites, and reels.',
    prefix: '',
    body,
    script: true,
  });
}

function detailPage(recipe) {
  const site = recipe.site || hostOf(recipe.url);
  const videoId = recipe.source === 'youtube' ? youtubeId(recipe.url) : '';
  const image = imageSource(recipe, '../');
  const langAttr = recipe.lang ? ` lang="${escapeHtml(recipe.lang)}"` : '';

  let hero = '';
  if (videoId) {
    hero = `<div class="hero embed">
      <iframe src="https://www.youtube-nocookie.com/embed/${escapeHtml(videoId)}" title="${escapeHtml(recipe.title)}" loading="lazy" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe>
    </div>`;
  } else if (image) {
    hero = `<figure class="hero"><img src="${escapeHtml(image)}" alt="" referrerpolicy="no-referrer"></figure>`;
  }

  const byline = [site, recipe.author ? `by ${recipe.author}` : '', recipe.added ? `added ${dateLabel(recipe.added)}` : '']
    .filter(Boolean)
    .map(escapeHtml)
    .join(' <span aria-hidden="true">&middot;</span> ');

  const tags = recipe.tags
    .map(
      (tag) =>
        `<li><a class="tag" href="../index.html?tag=${encodeURIComponent(tag)}">${escapeHtml(tag)}</a></li>`,
    )
    .join('');

  const facts = [
    ['Yield', recipe.yield],
    ['Time', recipe.time],
  ]
    .filter(([, value]) => value)
    .map(
      ([label, value]) =>
        `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`,
    )
    .join('');

  const ingredients = recipe.ingredients.length
    ? `<section class="section ingredients">
    <h2>Ingredients</h2>
    <ul${langAttr}>
      ${recipe.ingredients
        .map(
          (item) =>
            `<li><label><input type="checkbox"><span>${escapeHtml(item)}</span></label></li>`,
        )
        .join('\n      ')}
    </ul>
  </section>`
    : '';

  const steps = recipe.steps.length
    ? `<section class="section steps">
    <h2>Method</h2>
    <ol${langAttr}>
      ${recipe.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join('\n      ')}
    </ol>
  </section>`
    : '';

  const fallback =
    !recipe.ingredients.length && !recipe.steps.length
      ? `<p class="fallback">The source did not expose a written recipe. Open the original to cook along.</p>`
      : '';

  const description = recipe.description
    ? `<section class="section prose">
    <h2>About</h2>
    <p${langAttr}>${escapeHtml(recipe.description)}</p>
  </section>`
    : '';

  const original = safeLink(recipe.url);
  const body = `${detailHeader()}
<main class="wrap detail">
  <p class="kicker">${badge(recipe)}</p>
  <h1${langAttr}>${escapeHtml(recipe.title)}</h1>
  ${byline ? `<p class="byline">${byline}</p>` : ''}
  ${tags ? `<ul class="tags detail-tags">${tags}</ul>` : ''}
  ${hero}
  <div class="actions">
    <a class="btn" href="${original}" target="_blank" rel="noopener noreferrer">Open original <span aria-hidden="true">&#8599;</span></a>
    <button class="btn ghost" type="button" onclick="window.print()">Print</button>
  </div>
  ${facts ? `<dl class="facts">${facts}</dl>` : ''}
  ${description}
  ${ingredients}
  ${steps}
  ${fallback}
  <p class="print-source">Source: ${original}</p>
</main>
<footer class="site-footer wrap">
  <p>${REPOSITORY ? `<a href="https://github.com/${escapeHtml(REPOSITORY)}" target="_blank" rel="noopener">Cat &amp; Cook</a>` : 'Cat &amp; Cook'} &middot; saved ${escapeHtml(dateLabel(recipe.added) || 'recipe')}.</p>
</footer>`;

  return layout({
    title: `${recipe.title} - Cat & Cook`,
    description: snippet(recipe.description || `A vegan recipe saved from ${site}.`, 155),
    prefix: '../',
    body,
  });
}

const recipes = loadRecipes();

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
mkdirSync(join(DIST, 'r'), { recursive: true });
if (existsSync(ASSETS_DIR)) cpSync(ASSETS_DIR, join(DIST, 'assets'), { recursive: true });
writeFileSync(join(DIST, '.nojekyll'), '');
writeFileSync(join(DIST, 'index.html'), indexPage(recipes));
for (const recipe of recipes) {
  writeFileSync(join(DIST, 'r', `${recipe.slug}.html`), detailPage(recipe));
}

const withImage = recipes.filter((recipe) => recipe.image).length;
const withIngredients = recipes.filter((recipe) => recipe.ingredients.length).length;
console.log(
  `Built ${recipes.length} recipe${recipes.length === 1 ? '' : 's'} into dist/ (${withIngredients} with ingredients, ${withImage} with images)`,
);
