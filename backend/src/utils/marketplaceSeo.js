import { parseDocument, DomUtils } from "htmlparser2";
import MarketplaceModel from "../models/MarketplaceModel.js";
import { isMemoryDb } from "../config/memoryStore.js";
import { marketplacePublicDeletionQuery } from "./marketplaceDeletionService.js";
import { marketplaceCoverCachePublicUrl } from "./marketplaceCoverCache.js";
import { isSafeId } from "./validators.js";

const PAGE_SIZE = 1000;
const CACHE_MS = 5 * 60_000;
const cache = new Map();
const PUBLIC_FIELDS = "_id assetType slug title coverImage coverCache styles renderers renderer forms colors materials platforms accessType fileSize metadataModifiedTime createdAt updatedAt";
const STATIC_PATHS = ["/", "/models", "/scenes", "/guide", "/plugin", "/privacy", "/terms"];
const PUBLIC_SLUG = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,239}$/u;

export function seoOrigin() {
  const url = new URL(process.env.PUBLIC_BASE_URL || "https://3dipl.org");
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid public SEO origin");
  return url.origin;
}

export function escapeMarkup(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]);
}

function baseQuery(kind) {
  return { assetType: kind === "scenes" ? "scene" : "model", isPublished: true, metadataStatus: "complete", fileStatus: "ready" };
}

async function cached(key, loader) {
  const previous = cache.get(key);
  if (previous && previous.expires > Date.now()) {
    cache.delete(key);
    cache.set(key, previous);
    return previous.promise;
  }
  const entry = { expires: Date.now() + CACHE_MS, promise: Promise.resolve().then(loader) };
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > 40) cache.delete(cache.keys().next().value);
  try { return await entry.promise; } catch (error) {
    if (cache.get(key) === entry) cache.delete(key);
    throw error;
  }
}

export function clearMarketplaceSeoCache() { cache.clear(); }

function boundedQuery(query, sitemap = false) {
  if (isMemoryDb()) return query;
  if (sitemap) query.hint("public_sitemap_id_scan");
  return query.maxTimeMS(10_000);
}

async function sitemapRanges(kind) {
  return cached(`ranges:${kind}`, async () => {
    // Read only IDs through the covering index. Deleted rows may delimit a range,
    // but are never emitted by its public-asset query.
    const query = boundedQuery(MarketplaceModel.find(baseQuery(kind)).sort({ _id: 1 }).select("_id"), true);
    const rows = isMemoryDb() ? await query.lean() : query.lean().cursor({ batchSize: PAGE_SIZE });
    const ranges = [];
    let start = "", end = "", count = 0;
    for await (const row of rows) {
      const id = String(row._id);
      if (!start) start = id;
      end = id;
      count += 1;
      if (count === PAGE_SIZE) { ranges.push({ start, end }); start = ""; count = 0; }
      if (ranges.length >= 49_000) throw new Error("SEO sitemap catalog exceeds the supported size");
    }
    if (start) ranges.push({ start, end });
    return ranges;
  });
}

function xml(body, root = "urlset") {
  const namespaces = root === "urlset" ? ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"' : "";
  return `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${namespaces}>${body}</${root}>`;
}

export async function marketplaceSitemapIndex(origin = seoOrigin()) {
  const locations = [`${origin}/sitemaps/pages.xml`];
  for (const kind of ["models", "scenes"]) {
    for (const range of await sitemapRanges(kind)) locations.push(`${origin}/sitemaps/${kind}-${range.start}-${range.end}.xml`);
  }
  if (locations.length > 50_000) throw new Error("Too many sitemap partitions");
  return xml(locations.map((loc) => `<sitemap><loc>${escapeMarkup(loc)}</loc></sitemap>`).join(""), "sitemapindex");
}

function publicCover(model) {
  try { return marketplaceCoverCachePublicUrl(model); } catch { return ""; }
}

function lastModified(model) {
  const values = [model.metadataModifiedTime, model.coverCache?.generatedAt, model.updatedAt, model.createdAt]
    .filter(Boolean).map((value) => new Date(value).getTime()).filter(Number.isFinite);
  return values.length ? new Date(Math.min(Date.now(), Math.max(...values))).toISOString() : "";
}

export async function marketplaceSitemapPart(name, origin = seoOrigin()) {
  if (name === "pages.xml") return xml(STATIC_PATHS.map((pathname) => `<url><loc>${escapeMarkup(origin + pathname)}</loc></url>`).join(""));
  const match = /^(models|scenes)-([a-f0-9]{24})-([a-f0-9]{24})\.xml$/.exec(name);
  if (!match || match[2] > match[3]) return null;
  const [, kind, start, end] = match;
  return cached(`part:${origin}:${name}`, async () => {
    const ranges = await sitemapRanges(kind);
    if (!ranges.some((range) => range.start === start && range.end === end)) return null;
    const rows = await boundedQuery(MarketplaceModel.find({
      ...baseQuery(kind), ...marketplacePublicDeletionQuery(), _id: { $gte: start, $lte: end },
    }).sort({ _id: 1 }).select(PUBLIC_FIELDS).limit(PAGE_SIZE), true).lean();
    const body = rows.filter((row) => PUBLIC_SLUG.test(String(row.slug || ""))).map((row) => {
      const loc = `${origin}/${kind}/${encodeURIComponent(row.slug)}`;
      const cover = publicCover(row);
      const updated = lastModified(row);
      return `<url><loc>${escapeMarkup(loc)}</loc>${updated ? `<lastmod>${updated}</lastmod>` : ""}${cover ? `<image:image><image:loc>${escapeMarkup(origin + cover)}</image:loc></image:image>` : ""}</url>`;
    }).join("");
    return xml(body);
  });
}

export async function findSeoAsset(kind, slug) {
  if (!["models", "scenes"].includes(kind) || !PUBLIC_SLUG.test(String(slug || ""))) return null;
  const identity = [{ slug }];
  if (isSafeId(slug)) identity.push({ _id: slug });
  return boundedQuery(MarketplaceModel.findOne({ ...baseQuery(kind), ...marketplacePublicDeletionQuery(), $or: identity }).select(PUBLIC_FIELDS)).lean();
}

export function publicSeoAsset(model) {
  const cover = publicCover(model);
  const tags = (value) => (Array.isArray(value) ? value : []).slice(0, 32).map((item) => String(item).slice(0, 128));
  return {
    _id: String(model._id), assetType: model.assetType === "scene" ? "scene" : "model", slug: model.slug,
    title: String(model.title || "").slice(0, 1000),
    coverImage: cover ? { url: cover, alt: String(model.coverImage?.alt || model.title || "").slice(0, 1000), width: Number(model.coverCache?.width || 480), height: Number(model.coverCache?.height || 480) } : null,
    previewImages: [], renderer: String(model.renderer || "").slice(0, 128), renderers: tags(model.renderers), styles: tags(model.styles),
    forms: tags(model.forms), colors: tags(model.colors), materials: tags(model.materials), platforms: tags(model.platforms),
    accessType: model.accessType === "free" ? "free" : "member", isPublished: true, fileStatus: "ready", fileSize: Number(model.fileSize || 0),
    createdAt: model.createdAt, updatedAt: model.updatedAt,
  };
}

function jsonScript(value) { return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026"); }

export function renderMarketplaceSeoHtml(template, model, origin = seoOrigin()) {
  const asset = model ? publicSeoAsset(model) : null;
  const kind = asset?.assetType === "scene" ? "scenes" : "models";
  const title = asset ? `${asset.title} | 3DIPL` : "Not Found | 3DIPL";
  const description = asset ? `${asset.title}. 3D ${asset.assetType} on 3DIPL.${asset.platforms.length ? ` Formats: ${asset.platforms.join(", ")}.` : ""}${asset.renderers.length ? ` Renderers: ${asset.renderers.join(", ")}.` : ""}` : "This resource is not available.";
  const canonical = asset ? `${origin}/${kind}/${encodeURIComponent(asset.slug)}` : "";
  const image = asset?.coverImage ? origin + asset.coverImage.url : `${origin}/3dipl-d.jpg`;
  const document = parseDocument(template);
  const head = DomUtils.getElementsByTagName("head", document.children, true)[0];
  const root = DomUtils.getElementById("root", document.children, true);
  if (!head || !root) throw new Error("Frontend SEO template is missing head or root");
  for (const node of [...head.children]) {
    if (node.name === "title" || (node.name === "link" && node.attribs.rel === "canonical") || (node.name === "meta" && (
      ["description", "robots", "twitter:title", "twitter:description", "twitter:image"].includes(node.attribs.name)
      || ["og:title", "og:description", "og:url", "og:image", "og:image:width", "og:image:height"].includes(node.attribs.property)
    ))) DomUtils.removeElement(node);
  }
  const meta = `<title>${escapeMarkup(title)}</title><meta name="description" content="${escapeMarkup(description)}"><meta name="robots" content="${asset ? "index, follow, max-image-preview:large" : "noindex, follow"}">${canonical ? `<link rel="canonical" href="${escapeMarkup(canonical)}">` : ""}<meta property="og:title" content="${escapeMarkup(title)}"><meta property="og:description" content="${escapeMarkup(description)}"><meta property="og:image" content="${escapeMarkup(image)}">${canonical ? `<meta property="og:url" content="${escapeMarkup(canonical)}">` : ""}<meta name="twitter:title" content="${escapeMarkup(title)}"><meta name="twitter:description" content="${escapeMarkup(description)}"><meta name="twitter:image" content="${escapeMarkup(image)}">`;
  for (const node of [...parseDocument(meta).children]) DomUtils.appendChild(head, node);
  for (const node of [...root.children]) DomUtils.removeElement(node);
  const summary = asset
    ? `<main class="shell"><article class="panel"><nav><a href="/models">3D Models</a> / <a href="/scenes">3D Scenes</a></nav><h1>${escapeMarkup(asset.title)}</h1>${asset.coverImage ? `<figure><img src="${escapeMarkup(asset.coverImage.url)}" alt="${escapeMarkup(asset.coverImage.alt)}" width="${asset.coverImage.width}" height="${asset.coverImage.height}" style="max-width:100%;height:auto"></figure>` : ""}<p>${escapeMarkup(description)}</p><a href="/api/auth/google?returnTo=${encodeURIComponent(`/${kind}/${asset.slug}`)}">Sign in to download</a></article></main>`
    : '<main class="shell"><h1>Resource not found</h1><a href="/models">3D Models</a></main>';
  for (const node of [...parseDocument(summary).children]) DomUtils.appendChild(root, node);
  if (asset) {
    const bootstrap = `<script id="3dipl-public-asset" type="application/json">${jsonScript({ asset })}</script>`;
    const structured = { "@context": "https://schema.org", "@type": "WebPage", name: asset.title, description, url: canonical,
      ...(asset.coverImage ? { primaryImageOfPage: { "@type": "ImageObject", contentUrl: image, caption: asset.coverImage.alt } } : {}) };
    const body = DomUtils.getElementsByTagName("body", document.children, true)[0];
    for (const node of [...parseDocument(`${bootstrap}<script id="3dipl-asset-schema" type="application/ld+json">${jsonScript(structured)}</script>`).children]) DomUtils.appendChild(body, node);
  }
  return DomUtils.getOuterHTML(document);
}
