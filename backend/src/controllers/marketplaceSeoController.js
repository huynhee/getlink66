import crypto from "node:crypto";
import {
  findSeoAsset, marketplaceSitemapIndex, marketplaceSitemapPart, renderMarketplaceSeoHtml, seoOrigin,
} from "../utils/marketplaceSeo.js";

let templateCache;

async function frontendTemplate() {
  const url = new URL("/index.html", process.env.SEO_FRONTEND_ORIGIN || "http://frontend:8080");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid SEO frontend origin");
  if (templateCache?.url === url.href && templateCache.expires > Date.now()) return templateCache.promise;
  const entry = {
    url: url.href, expires: Date.now() + 5000,
    promise: fetch(url, { signal: AbortSignal.timeout(3000), redirect: "error", headers: { accept: "text/html" } }).then(async (response) => {
      if (!response.ok || !String(response.headers.get("content-type")).includes("text/html")) throw new Error("Frontend template unavailable");
      if (Number(response.headers.get("content-length") || 0) > 512 * 1024) throw new Error("Frontend template too large");
      const body = await response.text();
      if (Buffer.byteLength(body) > 512 * 1024) throw new Error("Frontend template too large");
      return body;
    }),
  };
  templateCache = entry;
  try { return await entry.promise; } catch (error) {
    if (templateCache === entry) templateCache = null;
    throw error;
  }
}

function sendXml(req, res, body) {
  if (body === null) return res.status(404).set("X-Robots-Tag", "noindex").type("text/plain").send("Sitemap not found");
  const etag = `"${crypto.createHash("sha256").update(body).digest("hex")}"`;
  res.set({ "Cache-Control": "public, max-age=300", ETag: etag });
  if (req.get("if-none-match") === etag) return res.status(304).end();
  return res.type("application/xml").send(body);
}

function unavailable(error, res, next) {
  res.set({ "X-Robots-Tag": "noindex", "Cache-Control": "no-store", "Retry-After": "30" });
  const wrapped = new Error("Public catalog is temporarily unavailable.", { cause: error });
  wrapped.status = 503;
  wrapped.code = "PUBLIC_CATALOG_UNAVAILABLE";
  return next(wrapped);
}

export async function sitemapIndex(req, res, next) {
  try { return sendXml(req, res, await marketplaceSitemapIndex()); } catch (error) { return unavailable(error, res, next); }
}

export async function sitemapPart(req, res, next) {
  try { return sendXml(req, res, await marketplaceSitemapPart(req.params.name)); } catch (error) { return unavailable(error, res, next); }
}

export function publicCatalogPage(kind) {
  return async (req, res, next) => {
    try {
      const asset = await findSeoAsset(kind, req.params.slug);
      const origin = seoOrigin();
      if (asset && asset.slug !== req.params.slug) return res.redirect(301, `${origin}/${kind}/${encodeURIComponent(asset.slug)}`);
      const body = renderMarketplaceSeoHtml(await frontendTemplate(), asset, origin);
      res.set("Cache-Control", asset ? "public, max-age=60" : "no-store");
      if (!asset) res.set("X-Robots-Tag", "noindex");
      return res.status(asset ? 200 : 404).type("html").send(body);
    } catch (error) { return unavailable(error, res, next); }
  };
}
