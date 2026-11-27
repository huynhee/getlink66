# Public Catalog And Google Images

## Public Surface

- Model and Scene names, metadata and preview images are public. Download
  options, sessions and file redemption still require the existing login,
  verification and billing checks.
- `/models/:slug` and `/scenes/:slug` return the same initial HTML to visitors
  and crawlers, with title, description, canonical, image and WebPage JSON-LD.
- The HTML embeds only the public asset snapshot. This keeps previews readable
  when a crawler cannot load the JSON API blocked by `/robots.txt`.
- Missing or unpublished assets return HTTP 404 with `noindex`. Source storage
  keys, Drive IDs, signed downloads, account data and Getlink history are never
  included in this HTML or sitemap.

## Sitemaps

Submit `https://3dipl.org/sitemap.xml` to the verified Search Console property.
It is an index containing `/sitemaps/pages.xml` and bounded catalog parts.
Each catalog part has at most 1,000 pages and uses public cached cover URLs in
`image:image` elements. Missing covers are omitted rather than replaced with
private API or Drive URLs. Newly published assets/covers are picked up after
the five-minute sitemap cache expires; the image similarity index is unrelated.

The covering MongoDB index `public_sitemap_id_scan` is required before enabling
the new frontend routes:

```javascript
await Model.collection.createIndex(
  { assetType: 1, isPublished: 1, metadataStatus: 1, fileStatus: 1, _id: 1 },
  { name: "public_sitemap_id_scan" }
);
```

The range inventory streams only IDs using this index. Catalog parts fetch a
bounded ID range; no deep skip pagination or unbounded image/document dump is
used. Query execution has a 10-second deadline and concurrent cache misses are
coalesced. A failed rebuild does not publish a partial XML document.

## Deployment And Checks

Deploy backend and frontend together, preserving production image-search build
arguments. The frontend Nginx sends sitemap/detail requests to `/api/seo` on the
backend. It strips Cookie and Authorization for these public HTML responses.
The backend reads `/index.html` from `http://frontend:8080`; configure optional
`SEO_FRONTEND_ORIGIN` only when using a different private frontend origin.
The template fetch is bounded and never forwards user credentials.

```bash
curl -fsS https://3dipl.org/sitemap.xml
curl -fsS https://3dipl.org/robots.txt
curl -fsS https://3dipl.org/models/EXISTING-SLUG
curl -sSI https://3dipl.org/models/nonexistent-seo-resource
curl -s -o /dev/null -w '%{http_code}\n' \
  https://3dipl.org/api/marketplace/models/VALID-ID/download-options
```

Check a real child sitemap and its cover URL: both must return 200, with XML and
image content types respectively. Check raw HTML for the model title and image,
and check the rendered page with and without JavaScript. An anonymous download
options/session request must still return 401. Do not create real download
sessions or charge accounts as a deployment test.

In Search Console, use Sitemaps to submit `sitemap.xml`, then URL Inspection on a
public detail page. Confirm the rendered title/image and canonical URL. Google
decides crawl timing, indexing and ranking; submission does not guarantee them.
No Gmail/Drive OAuth credential is reused to access Search Console.

## Rollback

Retain the prior backend and frontend image tags. Recreate only these two
services from the prior tags if either sitemap or public page checks fail.
The added index can remain: it changes no asset data. Do not roll back or stop
the separate whole-image index/search services, and do not change cookies,
private download keys, payment settings or catalog publication states.

## Verification

`npm run check` includes mocked sitemap/HTML/privacy/download-authorization
regressions. `QA_MODEL_LOGIN_ONLY=true npm run qa:smoke --prefix backend --
BUILD SCREENSHOTS RESULT` checks public previews and sign-in-to-download in
VI/EN, light/dark and desktop/mobile, including blocked-API bootstrap fixtures.
