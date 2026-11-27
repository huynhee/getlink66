import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { parseDocument, DomUtils } from "htmlparser2";
import { useMemoryDb } from "../src/config/memoryStore.js";

useMemoryDb();
const { default: Model } = await import("../src/models/MarketplaceModel.js");
const { default: seoRoutes } = await import("../src/routes/marketplaceSeoRoutes.js");
const { default: marketplaceRoutes } = await import("../src/routes/marketplaceRoutes.js");
const {
  clearMarketplaceSeoCache, findSeoAsset, marketplaceSitemapIndex, marketplaceSitemapPart, renderMarketplaceSeoHtml,
} = await import("../src/utils/marketplaceSeo.js");
const TEMPLATE = '<!DOCTYPE html><html><head><title>Old title</title><meta name="description" content="Old description"><meta property="og:image" content="/old.png"><link rel="icon" href="/favicon.png"><script type="module" src="/assets/app.js"></script></head><body><div id="root"></div></body></html>';
const origin = "https://3dipl.org";
const fixture = (number, extra = {}) => ({
  _id: `65b0${String(number).padStart(20, "0")}`, assetType: "model", source: { modelId: `seo-${number}` },
  slug: `seo-model-${number}`, title: `SEO model ${number}`, isPublished: true, metadataStatus: "complete", fileStatus: "ready", deletionStatus: "active", ...extra,
});

test("image sitemaps partition the public catalog and exclude private, deleted and incomplete assets", async () => {
  await Model.deleteMany({});
  clearMarketplaceSeoCache();
  await Model.insertMany(Array.from({ length: 1002 }, (_, index) => fixture(index + 1)));
  await Model.create(fixture(1100, { isPublished: false, slug: "private-model" }));
  await Model.create(fixture(1101, { deletionStatus: "trashed", slug: "deleted-model" }));
  await Model.create(fixture(1102, { metadataStatus: "incomplete", slug: "incomplete-model" }));
  await Model.create(fixture(1103, { fileStatus: "failed", slug: "missing-file" }));
  await Model.create(fixture(1104, { assetType: "scene", slug: "public-scene" }));
  const localizedSlug = "ph\u00f2ng-kh\u00e1ch";
  await Model.create(fixture(1105, { slug: localizedSlug }));
  const index = await marketplaceSitemapIndex(origin);
  const document = parseDocument(index, { xmlMode: true });
  const locations = DomUtils.getElementsByTagName("loc", document.children, true).map((element) => DomUtils.textContent(element));
  assert.equal(locations.length, 4);
  let combined = "";
  for (const location of locations) {
    const body = await marketplaceSitemapPart(location.split("/").at(-1), origin);
    const parsed = parseDocument(body, { xmlMode: true });
    assert.ok(DomUtils.getElementsByTagName("url", parsed.children, true).length <= 1000);
    combined += body;
  }
  assert.equal((combined.match(/<loc>https:\/\/3dipl.org\/models\/seo-model-/g) || []).length, 1002);
  assert.match(combined, /\/scenes\/public-scene/);
  assert.ok(combined.includes(`/models/${encodeURIComponent(localizedSlug)}`));
  assert.equal((await findSeoAsset("models", localizedSlug)).slug, localizedSlug);
  assert.doesNotMatch(combined, /private-model|deleted-model|incomplete-model|missing-file|\/api\/|drive\.google|fileUrl/);
  assert.equal(await marketplaceSitemapPart("models-000000000000000000000000-ffffffffffffffffffffffff.xml", origin), null);
  assert.equal(await marketplaceSitemapPart("../../private.xml", origin), null);
  assert.equal(await findSeoAsset("models", "private-model"), null);
  assert.equal(await findSeoAsset("models", "deleted-model"), null);
  assert.equal(await findSeoAsset("models", "../admin"), null);
  assert.equal(await findSeoAsset("scenes", "seo-model-1"), null);
});

test("sitemaps use cached public images and HTML safely bootstraps only public metadata", async () => {
  const keys = ["MARKETPLACE_COVER_CACHE_ENABLED", "MARKETPLACE_COVER_CACHE_DIR", "MARKETPLACE_COVER_PUBLIC_BASE_URL"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "3dipl-seo-cover-"));
  try {
    process.env.MARKETPLACE_COVER_CACHE_ENABLED = "true";
    process.env.MARKETPLACE_COVER_CACHE_DIR = root;
    process.env.MARKETPLACE_COVER_PUBLIC_BASE_URL = "/media/covers";
    const model = fixture(1200, {
      slug: "public-image", title: 'Desk & chair </script><img src=x onerror="bad()">',
      fileUrl: "https://storage.example/private.zip?secret=hidden", driveFileId: "private-drive-file",
      coverImage: { driveFileId: "private-cover-drive-id", alt: 'Desk & "chair"' },
      coverCache: { status: "ready", key: "model/65/b0/65b000000000000000001200-0011223344556677.webp", width: 480, height: 480 },
      renderers: ["Corona"], platforms: ["3ds Max"],
    });
    const imagePath = path.join(root, model.coverCache.key);
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    fs.writeFileSync(imagePath, "fixture");
    await Model.deleteMany({});
    await Model.create(model);
    clearMarketplaceSeoCache();
    const index = await marketplaceSitemapIndex(origin);
    const name = index.match(/models-[a-f0-9-]+\.xml/)[0];
    const part = await marketplaceSitemapPart(name, origin);
    assert.match(part, /<image:loc>https:\/\/3dipl.org\/media\/covers\/model\//);
    const html = renderMarketplaceSeoHtml(TEMPLATE, model, origin);
    const doc = parseDocument(html);
    const rootElement = DomUtils.getElementById("root", doc.children);
    const bootstrap = JSON.parse(DomUtils.textContent(DomUtils.getElementById("3dipl-public-asset", doc.children)));
    assert.equal(bootstrap.asset.title, model.title);
    assert.match(bootstrap.asset.coverImage.url, /^\/media\/covers\//);
    assert.equal(DomUtils.getElementsByTagName("h1", rootElement.children).length, 1);
    assert.equal(DomUtils.getElementsByTagName("img", rootElement.children).length, 1);
    assert.equal(DomUtils.getElementsByTagName("title", doc.children, true).length, 1);
    assert.doesNotMatch(html, /private-drive|private-cover-drive|storage\.example|secret=hidden|onerror="bad/);
    assert.match(html, /max-image-preview:large/);
    assert.match(html, /\/assets\/app.js/);
    assert.match(html, /application\/ld\+json/);
    const missing = renderMarketplaceSeoHtml(TEMPLATE, null, origin);
    assert.match(missing, /noindex, follow/);
    assert.doesNotMatch(missing, /3dipl-public-asset/);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    fs.rmSync(root, { recursive: true, force: true });
    clearMarketplaceSeoCache();
  }
});

test("public HTML is identical for bots and guests, supports real 404s and conditional sitemaps", async () => {
  await Model.deleteMany({});
  await Model.create(fixture(1300));
  clearMarketplaceSeoCache();
  const app = express();
  app.get("/index.html", (_req, res) => res.type("html").send(TEMPLATE));
  app.use("/api/seo", seoRoutes);
  app.use("/api", marketplaceRoutes);
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ message: error.message }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const localOrigin = `http://127.0.0.1:${server.address().port}`;
  const previousOrigin = process.env.SEO_FRONTEND_ORIGIN;
  process.env.SEO_FRONTEND_ORIGIN = localOrigin;
  try {
    const guest = await fetch(`${localOrigin}/api/seo/models/seo-model-1300`);
    const bot = await fetch(`${localOrigin}/api/seo/models/seo-model-1300`, { headers: { "user-agent": "Googlebot", host: "evil.example" } });
    assert.equal(guest.status, 200);
    assert.equal(await guest.text(), await bot.text());
    const missing = await fetch(`${localOrigin}/api/seo/models/missing`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get("x-robots-tag"), "noindex");
    const index = await fetch(`${localOrigin}/api/seo/sitemap.xml`);
    assert.match(index.headers.get("content-type"), /application\/xml/);
    assert.equal((await fetch(`${localOrigin}/api/seo/sitemap.xml`, { headers: { "if-none-match": index.headers.get("etag") } })).status, 304);
    assert.equal((await fetch(`${localOrigin}/api/seo/sitemaps/invalid.xml`)).status, 404);
    const redirect = await fetch(`${localOrigin}/api/seo/models/${fixture(1300)._id}`, { redirect: "manual" });
    assert.equal(redirect.status, 301);
    assert.match(redirect.headers.get("location"), /\/models\/seo-model-1300$/);
    for (const kind of ["models", "scenes"]) {
      assert.equal((await fetch(`${localOrigin}/api/marketplace/${kind}/${fixture(1300)._id}/download-options`)).status, 401);
      assert.equal((await fetch(`${localOrigin}/api/marketplace/${kind}/${fixture(1300)._id}/download-session`, { method: "POST" })).status, 401);
    }
    assert.equal((await fetch(`${localOrigin}/api/download/session/private-session/file`)).status, 401);
  } finally {
    if (previousOrigin === undefined) delete process.env.SEO_FRONTEND_ORIGIN;
    else process.env.SEO_FRONTEND_ORIGIN = previousOrigin;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
