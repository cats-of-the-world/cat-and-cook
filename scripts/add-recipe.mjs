#!/usr/bin/env node
/**
 * Add or refresh a saved recipe link.
 *
 *   node scripts/add-recipe.mjs --url URL [--title TITLE] [--tags "quick, tofu"]
 *
 * Fetches metadata (YouTube/TikTok oEmbed, OpenGraph, schema.org/Recipe),
 * caches the thumbnail under assets/img, and writes recipes/<date>-<slug>.json.
 * Re-running with a URL that is already saved updates it in place.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RECIPES_DIR = join(ROOT, 'recipes');
const IMG_DIR = join(ROOT, 'assets', 'img');
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function warn(message) {
  console.error(`  ! ${message}`);
}

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out[key] = '';
    } else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.url) fail('missing --url');

const inputUrl = String(args.url).trim();
let parsed;
try {
  parsed = new URL(inputUrl);
} catch {
  fail(`not a valid URL: ${inputUrl}`);
}
if (!/^https?:$/.test(parsed.protocol)) fail('URL must start with http:// or https://');

function canonicalize(value) {
  const url = new URL(value);
  url.hash = '';
  const host = url.hostname.toLowerCase().replace(/^www\./, '');

  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    if (id) return `https://www.youtube.com/watch?v=${id}`;
  }
  if (/(^|\.)youtube\.com$/.test(host)) {
    const id =
      url.searchParams.get('v') ||
      (url.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/) || [])[1];
    if (id) return `https://www.youtube.com/watch?v=${id}`;
  }

  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$|igsh$|si$)/i.test(key)) url.searchParams.delete(key);
  }
  if (/(^|\.)(instagram\.com|tiktok\.com)$/.test(host)) url.search = '';
  url.hostname = url.hostname.replace(/^www\./, '');
  if (url.pathname !== '/') url.pathname = url.pathname.replace(/\/+$/, '');
  return url.toString();
}

const canonical = canonicalize(parsed);
const canonicalUrl = new URL(canonical);
const host = canonicalUrl.hostname.toLowerCase().replace(/^www\./, '');

function classify() {
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return 'youtube';
  if (/(^|\.)(instagram\.com|tiktok\.com)$/.test(host)) return 'reel';
  return 'website';
}
const source = classify();

function decodeBody(buffer, contentType) {
  let charset = (/charset=["']?([\w-]+)/i.exec(contentType) || [])[1];
  if (!charset) {
    if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
      charset = 'utf-8';
    } else {
      const head = buffer.subarray(0, 2048).toString('latin1');
      charset = (/<meta[^>]+charset=["']?([\w-]+)/i.exec(head) || [])[1] || 'utf-8';
    }
  }
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return buffer.toString('utf8');
  }
}

async function fetchText(
  url,
  { accept = 'text/html,application/xhtml+xml', timeout = 15000, headers = {} } = {},
) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: {
      'user-agent': UA,
      accept,
      'accept-language': 'en-US,en;q=0.9',
      ...headers,
    },
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return decodeBody(
    Buffer.from(await response.arrayBuffer()),
    response.headers.get('content-type') || '',
  );
}

function decodeEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(parseInt(dec, 10));
      } catch {
        return '';
      }
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Strip markup and collapse a single line. */
function clean(value) {
  if (value === null || value === undefined) return '';
  return decodeEntities(String(value).replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strip markup but keep paragraph and line breaks. */
function cleanMultiline(value) {
  if (value === null || value === undefined) return '';
  return decodeEntities(
    String(value)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|li|div)>/gi, '\n')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function clip(value, max) {
  if (value.length <= max) return value;
  return `${value.slice(0, max).replace(/\s+\S*$/, '')}...`;
}

function metaTags(html) {
  const meta = {};
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = {};
    for (const attr of tag[0].matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attrs[attr[1].toLowerCase()] = decodeEntities(attr[2] ?? attr[3] ?? '');
    }
    const key = (attrs.property || attrs.name || '').toLowerCase();
    if (key && attrs.content !== undefined && meta[key] === undefined) meta[key] = attrs.content;
  }
  return meta;
}

function titleTag(html) {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? clean(match[1]) : '';
}

function collectJsonLd(value, out) {
  if (Array.isArray(value)) {
    for (const item of value) collectJsonLd(item, out);
    return;
  }
  if (!value || typeof value !== 'object') return;
  out.push(value);
  for (const key of ['@graph', 'mainEntity', 'itemListElement', 'hasPart']) {
    if (value[key]) collectJsonLd(value[key], out);
  }
}

function jsonLdNodes(html) {
  const nodes = [];
  for (const block of html.matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    const raw = block[1].trim().replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '');
    try {
      collectJsonLd(JSON.parse(raw), nodes);
    } catch {
      // Some pages ship invalid JSON-LD; the rest of the metadata still works.
    }
  }
  return nodes;
}

function hasType(node, type) {
  const wanted = type.toLowerCase();
  return [].concat(node['@type'] || []).some((value) => String(value).toLowerCase() === wanted);
}

function nodeValue(value, nodes) {
  if (!value) return '';
  if (typeof value === 'string') return clean(value);
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    return value.map((item) => nodeValue(item, nodes)).filter(Boolean).join(', ');
  }
  if (typeof value === 'object') {
    if (value.name) return nodeValue(value.name, nodes);
    if (value['@id']) {
      const target = nodes.find((node) => node['@id'] === value['@id']);
      if (target?.name) return nodeValue(target.name, nodes);
    }
  }
  return '';
}

function imageUrl(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return imageUrl(value[0]);
  if (typeof value === 'object') return imageUrl(value.url || value.contentUrl);
  return '';
}

function absolutize(value, base) {
  if (!value) return '';
  try {
    return new URL(value, base).href;
  } catch {
    return '';
  }
}

function asArray(value) {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function instructions(value) {
  const out = [];
  const walk = (item) => {
    if (!item) return;
    if (typeof item === 'string') {
      const text = clean(item);
      if (text) out.push(text);
      return;
    }
    if (Array.isArray(item)) {
      item.forEach(walk);
      return;
    }
    if (typeof item === 'object') {
      if (item.itemListElement) walk(item.itemListElement);
      const text = clean(item.text || '');
      if (text) out.push(text);
    }
  };
  walk(value);
  return out;
}

function isoMinutes(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return 0;
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!match) return 0;
  return (
    (Number(match[1]) || 0) * 24 * 60 +
    (Number(match[2]) || 0) * 60 +
    (Number(match[3]) || 0) +
    Math.round((Number(match[4]) || 0) / 60)
  );
}

function humanMinutes(minutes) {
  if (!minutes) return '';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} min`;
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
}

function recipeTime(recipe) {
  const total = isoMinutes(recipe.totalTime);
  if (total) return humanMinutes(total);
  const prep = isoMinutes(recipe.prepTime);
  const cook = isoMinutes(recipe.cookTime);
  return humanMinutes(prep + cook) || humanMinutes(prep) || humanMinutes(cook);
}

function normalizeLang(value) {
  if (!value) return '';
  if (typeof value === 'object') value = value.alternateName || value.name || '';
  const tag = String(value).trim().replace(/_/g, '-').toLowerCase();
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(tag)) return '';
  return tag.replace(/-([a-z]{2}|\d{3})(?=-|$)/g, (_, part) => `-${part.toUpperCase()}`);
}

function pageLang(html, meta, recipe) {
  const candidates = [
    recipe ? recipe.inLanguage : '',
    (html.match(/<html\b[^>]*\blang\s*=\s*["']([^"']+)["']/i) || [])[1],
    meta['og:locale'],
  ];
  for (const value of candidates) {
    const lang = normalizeLang(value);
    if (lang) return lang;
  }
  return '';
}

function pageMeta(html, pageUrl) {
  const meta = metaTags(html);
  const nodes = jsonLdNodes(html);
  const recipe = nodes.find((node) => hasType(node, 'Recipe'));

  const result = {};
  const ogTitle = meta['og:title'] || meta['twitter:title'] || titleTag(html);
  const ogDescription =
    meta['og:description'] || meta['description'] || meta['twitter:description'] || '';

  result.title = clean(recipe?.name) || clean(ogTitle);
  result.description =
    clip(cleanMultiline(recipe?.description), 1800) || clip(cleanMultiline(ogDescription), 1200);
  result.image =
    absolutize(imageUrl(recipe?.image), pageUrl) ||
    absolutize(meta['og:image'] || meta['og:image:secure_url'] || meta['twitter:image'], pageUrl);
  result.author = nodeValue(recipe?.author, nodes);
  result.site = clean(meta['og:site_name']);
  result.lang = pageLang(html, meta, recipe);

  if (recipe) {
    result.ingredients = asArray(recipe.recipeIngredient).map(clean).filter(Boolean);
    result.steps = instructions(recipe.recipeInstructions);
    result.yield =
      asArray(recipe.recipeYield)
        .map((value) => nodeValue(value, nodes))
        .filter(Boolean)[0] || '';
    result.time = recipeTime(recipe);
  }
  return result;
}

async function youtubeMeta(url, id) {
  const meta = {
    image: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    site: 'YouTube',
  };

  try {
    const data = JSON.parse(
      await fetchText(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
        { accept: 'application/json' },
      ),
    );
    meta.title = clean(data.title);
    meta.author = clean(data.author_name);
    if (data.thumbnail_url) meta.image = data.thumbnail_url;
  } catch (error) {
    warn(`YouTube oEmbed failed: ${error.message}`);
  }

  try {
    const html = await fetchText(url);
    const description = html.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
    if (description) {
      try {
        meta.description = clip(
          cleanMultiline(JSON.parse(`"${description[1]}"`)),
          1800,
        );
      } catch {
        // Ignore malformed player metadata.
      }
    }
    if (!meta.title) meta.title = clean(titleTag(html).replace(/\s*-\s*YouTube$/, ''));
    if (!meta.author) {
      const channel = html.match(/"ownerChannelName":"((?:[^"\\]|\\.)*)"/);
      if (channel) meta.author = clean(JSON.parse(`"${channel[1]}"`));
    }
  } catch (error) {
    warn(`YouTube page fetch failed: ${error.message}`);
  }

  return meta;
}

async function tiktokMeta(url) {
  try {
    const data = JSON.parse(
      await fetchText(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`, {
        accept: 'application/json',
      }),
    );
    return {
      title: clean(data.title),
      author: clean(data.author_name),
      image: data.thumbnail_url || '',
      site: 'TikTok',
    };
  } catch (error) {
    warn(`TikTok oEmbed failed: ${error.message}`);
    return {};
  }
}

async function instagramMeta(url) {
  try {
    const html = await fetchText(url);
    const meta = metaTags(html);
    const title = clean(meta['og:title']);
    const description = clean(meta['og:description']);
    // Logged-out Instagram serves a generic shell instead of the post.
    if (!title || /^instagram$/i.test(title) || /^see instagram photos/i.test(description)) {
      return {};
    }
    return {
      title,
      description,
      image: meta['og:image'] || '',
      site: 'Instagram',
    };
  } catch (error) {
    warn(`Instagram blocked metadata: ${error.message}`);
    return {};
  }
}

function linesFrom(value) {
  return cleanMultiline(value)
    .split('\n')
    .map(clean)
    .filter(Boolean);
}

function wordpressItemMeta(item, pageUrl) {
  const yoast =
    item.yoast_head_json && typeof item.yoast_head_json === 'object' ? item.yoast_head_json : {};
  const fragments = [
    typeof item.yoast_head === 'string' ? item.yoast_head : '',
    yoast.schema ? `<script type="application/ld+json">${JSON.stringify(yoast.schema)}</script>` : '',
    typeof item.content?.rendered === 'string' ? item.content.rendered : '',
  ];
  const meta = pageMeta(fragments.join('\n'), pageUrl);

  if (!meta.title) meta.title = clean(item.title?.rendered);
  if (!meta.site && yoast.og_site_name) meta.site = clean(yoast.og_site_name);
  if (!meta.lang && yoast.og_locale) meta.lang = normalizeLang(yoast.og_locale);
  if (!meta.image && yoast.og_image?.[0]?.url) meta.image = yoast.og_image[0].url;
  if (!meta.description && yoast.description) {
    meta.description = clip(cleanMultiline(yoast.description), 1200);
  }

  // Receiteria keeps its recipe in WordPress ACF fields with Portuguese field names.
  const acf = item.acf && typeof item.acf === 'object' ? item.acf : {};
  const ingredients = [];
  const steps = [];
  for (let index = 1; index <= 3; index += 1) {
    const suffix = String(index).padStart(2, '0');
    const ingredientList = acf[`ingredientes-lista-${suffix}`];
    if (typeof ingredientList === 'string') ingredients.push(...linesFrom(ingredientList));
    const stepList = acf[`lista-passoapasso-${suffix}`];
    if (typeof stepList === 'string') steps.push(...linesFrom(stepList));
  }
  if (!meta.ingredients?.length && ingredients.length) meta.ingredients = ingredients;
  if (!meta.steps?.length && steps.length) meta.steps = steps;
  if (!meta.yield && typeof acf.rendimento === 'string') meta.yield = clean(acf.rendimento);
  if (!meta.time) {
    const minutes = Number(acf.tempo);
    if (Number.isFinite(minutes) && minutes > 0) meta.time = humanMinutes(Math.round(minutes));
  }
  if (!meta.author && typeof acf.nomedafonte === 'string') meta.author = clean(acf.nomedafonte);

  return meta;
}

function originVariants(url) {
  const parsed = new URL(url);
  const bare = parsed.hostname.replace(/^www\./, '');
  const other = parsed.hostname === bare ? `www.${bare}` : bare;
  const port = parsed.port ? `:${parsed.port}` : '';
  return [...new Set([parsed.hostname, other])].map((host) => `${parsed.protocol}//${host}${port}`);
}

/**
 * Fetch a wp-json endpoint. Cloudflare challenges vary by GitHub runner IP, so
 * try both www and bare host directly, then fall back to the r.jina.ai reader
 * (which fetches server-side) when the direct attempts were blocked.
 */
async function fetchWordpressJson(origins, path) {
  const errors = [];
  for (const origin of origins) {
    const url = `${origin}${path}`;
    let body;
    try {
      body = await fetchText(url, { accept: 'application/json', timeout: 12000 });
    } catch (error) {
      // 400/401/404 mean this is not a public WordPress REST API; a proxy will not help.
      const retryable = !/^HTTP (400|401|404)\b/.test(error.message);
      errors.push({ message: `${origin}: ${error.message}`, retryable });
      continue;
    }
    try {
      return JSON.parse(body);
    } catch {
      errors.push({ message: `${origin}: response was not JSON`, retryable: false });
    }
  }

  if (!errors.some((error) => error.retryable)) {
    throw new Error(errors.map((error) => error.message).join('; ') || 'no origins');
  }

  try {
    const body = await fetchText(`https://r.jina.ai/${origins[0]}${path}`, {
      accept: 'text/plain',
      timeout: 25000,
      headers: { 'x-return-format': 'text' },
    });
    const data = JSON.parse(body);
    warn(
      `WordPress REST API blocked directly (${errors.map((error) => error.message).join('; ')}); read through r.jina.ai.`,
    );
    return data;
  } catch (error) {
    throw new Error(`${errors.map((entry) => entry.message).join('; ')}; reader: ${error.message}`);
  }
}

async function wordpressMeta(url) {
  const parsed = new URL(url);
  const slug = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
  if (!slug) return {};
  const origins = originVariants(url);

  let types;
  try {
    types = await fetchWordpressJson(origins, '/wp-json/wp/v2/types');
  } catch (error) {
    warn(`WordPress REST API lookup failed: ${error.message}`);
    return {};
  }

  const bases = [];
  for (const [key, type] of Object.entries(types || {})) {
    const restBase = type && type.rest_base;
    if (typeof restBase === 'string' && /receit|recipe/i.test(`${key} ${restBase}`)) {
      bases.push(restBase);
    }
  }
  if (!bases.length) bases.push('posts');

  const expectedPath = parsed.pathname.replace(/\/+$/, '');
  for (const restBase of [...new Set(bases)].slice(0, 3)) {
    let items;
    try {
      items = await fetchWordpressJson(
        origins,
        `/wp-json/wp/v2/${encodeURIComponent(restBase)}?slug=${encodeURIComponent(slug)}`,
      );
    } catch (error) {
      warn(`WordPress REST API ${restBase} lookup failed: ${error.message}`);
      continue;
    }
    if (!Array.isArray(items)) continue;
    const item = items.find((entry) => {
      try {
        return new URL(entry.link).pathname.replace(/\/+$/, '') === expectedPath;
      } catch {
        return false;
      }
    });
    if (!item) {
      warn(`No WordPress ${restBase} entry matched ${expectedPath}.`);
      continue;
    }
    const meta = wordpressItemMeta(item, url);
    if (meta.title) {
      warn(`Direct page blocked; read details through the WordPress REST API (${restBase}).`);
      return meta;
    }
  }
  return {};
}

function mergeMeta(primary, fallback) {
  const merged = { ...fallback };
  for (const [key, value] of Object.entries(primary || {})) {
    if (value === '' || value === null || value === undefined) continue;
    if (Array.isArray(value) && !value.length) continue;
    merged[key] = value;
  }
  return merged;
}

async function catalogueMeta(url, kind) {
  let meta = {};
  try {
    meta = pageMeta(await fetchText(url), url);
  } catch (error) {
    warn(`Could not read ${kind} page: ${error.message}`);
  }

  // Cloudflare in front of WordPress blocks the HTML but often leaves wp-json open.
  if (!meta.title || !(meta.ingredients?.length || meta.steps?.length)) {
    const fallback = await wordpressMeta(url);
    if (Object.keys(fallback).length) meta = mergeMeta(meta, fallback);
  }
  return meta;
}

function fallbackTitle() {
  if (source === 'youtube') return 'YouTube video';
  if (source === 'reel') return host === 'tiktok.com' ? 'TikTok video' : 'Instagram reel';
  const segment = decodeURIComponent(canonicalUrl.pathname.split('/').filter(Boolean).pop() || '')
    .replace(/\.(html?|php|aspx?)$/i, '')
    .replace(/[-_+]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .trim();
  return segment.length > 2 && segment.length < 90 ? segment : `Recipe from ${host}`;
}

async function cacheImage(image, slug) {
  if (!/^https?:\/\//i.test(image || '')) return '';
  try {
    const response = await fetch(image, {
      redirect: 'follow',
      headers: {
        'user-agent': UA,
        referer: canonical,
        accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
      },
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const type = (response.headers.get('content-type') || '').toLowerCase();
    if (!type.startsWith('image/') || type.includes('svg')) {
      throw new Error(`unusable content type "${type || 'unknown'}"`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length) throw new Error('empty image');
    if (buffer.length > MAX_IMAGE_BYTES) throw new Error('image too large');

    const ext = type.includes('png')
      ? 'png'
      : type.includes('webp')
        ? 'webp'
        : type.includes('gif')
          ? 'gif'
          : 'jpg';
    mkdirSync(IMG_DIR, { recursive: true });
    const relPath = `assets/img/${slug}.${ext}`;
    writeFileSync(join(ROOT, relPath), buffer);
    return relPath;
  } catch (error) {
    warn(`Thumbnail not cached (${error.message}); keeping the remote image.`);
    return '';
  }
}

function slugify(value) {
  return String(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
}

function normalizeTags(values) {
  const seen = new Set();
  const out = [];
  for (const raw of values) {
    const tag = String(raw).replace(/[|,]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function loadSaved() {
  if (!existsSync(RECIPES_DIR)) return [];
  const saved = [];
  for (const file of readdirSync(RECIPES_DIR).filter((name) => name.endsWith('.json'))) {
    try {
      const data = JSON.parse(readFileSync(join(RECIPES_DIR, file), 'utf8'));
      if (!data?.url) continue;
      saved.push({ file: join(RECIPES_DIR, file), slug: file.replace(/\.json$/, ''), data });
    } catch (error) {
      warn(`Skipping unreadable ${file}: ${error.message}`);
    }
  }
  return saved;
}

const saved = loadSaved();
const existing = saved.find((entry) => {
  try {
    return canonicalize(entry.data.url) === canonical;
  } catch {
    return false;
  }
});

const today = new Date().toISOString().slice(0, 10);
const overrideTitle = clean(args.title || '');
const inputTags = String(args.tags || '').split(',').map((tag) => tag.trim()).filter(Boolean);

const videoId = source === 'youtube' ? canonicalUrl.searchParams.get('v') || '' : '';
let meta = {};
if (videoId) {
  meta = await youtubeMeta(canonical, videoId);
} else if (source === 'reel') {
  meta = host === 'tiktok.com' ? await tiktokMeta(canonical) : await instagramMeta(canonical);
} else {
  meta = await catalogueMeta(canonical, 'recipe');
}

const title = overrideTitle || clean(meta.title) || existing?.data.title || fallbackTitle();
const base = slugify(title) || slugify(host) || 'recipe';
const date = existing?.data.added || today;
const slug = existing ? existing.slug : uniqueSlug(`${today}-${base}`);
const file = join(RECIPES_DIR, `${slug}.json`);

const cachedImage = meta.image ? await cacheImage(meta.image, slug) : '';
const image = cachedImage || existing?.data.image || meta.image || '';

if (
  cachedImage &&
  typeof existing?.data.image === 'string' &&
  existing.data.image.startsWith('assets/img/') &&
  existing.data.image !== cachedImage
) {
  const oldPath = join(ROOT, existing.data.image);
  const imageRoot = join(ROOT, 'assets', 'img') + sep;
  if (oldPath.startsWith(imageRoot)) rmSync(oldPath, { force: true });
}

function uniqueSlug(candidate) {
  let attempt = candidate;
  let index = 2;
  while (existsSync(join(RECIPES_DIR, `${attempt}.json`))) {
    attempt = `${candidate}-${index}`;
    index += 1;
  }
  return attempt;
}

const recipe = {
  url: canonical,
  title,
  source,
  site: clean(meta.site) || existing?.data.site || host,
  author: clean(meta.author) || existing?.data.author || '',
  lang: normalizeLang(meta.lang) || existing?.data.lang || '',
  added: date,
  time: clean(meta.time) || existing?.data.time || '',
  yield: clean(meta.yield) || existing?.data.yield || '',
  tags: normalizeTags([...(Array.isArray(existing?.data.tags) ? existing.data.tags : []), ...inputTags]),
  image,
  description: cleanMultiline(meta.description) || existing?.data.description || '',
  ingredients:
    (Array.isArray(meta.ingredients) && meta.ingredients.length ? meta.ingredients : null) ||
    (Array.isArray(existing?.data.ingredients) ? existing.data.ingredients : []),
  steps:
    (Array.isArray(meta.steps) && meta.steps.length ? meta.steps : null) ||
    (Array.isArray(existing?.data.steps) ? existing.data.steps : []),
};

const ORDER = [
  'url',
  'title',
  'source',
  'site',
  'author',
  'lang',
  'added',
  'time',
  'yield',
  'tags',
  'image',
  'description',
  'ingredients',
  'steps',
];
const output = {};
for (const key of ORDER) {
  const value = recipe[key];
  if (value === '' || (Array.isArray(value) && value.length === 0)) continue;
  output[key] = value;
}
for (const [key, value] of Object.entries(existing?.data || {})) {
  if (!(key in output) && !ORDER.includes(key)) output[key] = value;
}

mkdirSync(RECIPES_DIR, { recursive: true });
writeFileSync(file, `${JSON.stringify(output, null, 2)}\n`);

const details = [
  `${output.ingredients?.length || 0} ingredients`,
  `${output.steps?.length || 0} steps`,
  output.time,
].filter(Boolean);

console.log(`${existing ? 'Updated' : 'Added'} "${title}" (${source})`);
console.log(`  ${relative(ROOT, file)}`);
if (image) console.log(`  image: ${cachedImage ? 'cached' : 'remote'} ${image}`);
console.log(`  ${details.join(', ')}`);
if (!overrideTitle && !meta.title) {
  console.log('  tip: metadata was unavailable; pass --title to name this recipe properly');
}
