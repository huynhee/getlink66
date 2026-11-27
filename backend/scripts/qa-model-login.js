import assert from "node:assert/strict";
import path from "node:path";

export async function verifyModelLogin(page, context, { origin, screenshotRoot, viewport }) {
  const account = await context.request.get(`${origin}/api/auth/user`).then((response) => response.json());
  assert.ok(account.user?._id);
  const template = await context.request.get(`${origin}/index.html`).then((response) => response.text());
  const preferences = await page.evaluate(() => ({ language: localStorage.getItem("language"), theme: localStorage.getItem("3dipl-theme") }));
  let signedIn = false;
  let useBootstrap = false;
  const oauthRequests = [];
  const mutations = [];
  const model = { _id: "65b000000000000000009999", assetType: "model", slug: "qa-public-model", title: "Public desk and chair", isPublished: true,
    fileStatus: "ready", coverImage: { url: "/3dipl-d.jpg", alt: "Desk and chair" }, previewImages: [], accessType: "member",
    styles: ["modern"], renderers: ["corona"], renderer: "corona", forms: [], colors: [], materials: [], platforms: ["3ds Max"], fileSize: 1024 };
  const patterns = ["**/api/auth/user", "**/api/account/events", /\/api\/auth\/google\?/, "**/api/marketplace/models/qa-public-model?*",
    `${origin}/models/qa-public-model?*`, "**/api/marketplace/models/qa-public-model/recommendations?*"];
  const handlers = [
    (route) => route.fulfill({ json: signedIn ? account : { user: null, defaultLanguage: "en" } }),
    (route) => route.fulfill({ status: 204, body: "" }),
    (route) => { oauthRequests.push(new URL(route.request().url())); return route.fulfill({ contentType: "text/html", body: "<title>OAuth fixture</title>No Google request" }); },
    (route) => useBootstrap
      ? route.fulfill({ status: 403, json: { message: "API unavailable to crawler fixture" } })
      : route.fulfill({ json: { asset: model, downloadProtection: { enabled: false }, recommendations: { deferred: true } } }),
    (route) => route.fulfill({ contentType: "text/html", body: useBootstrap
      ? template.replace("</body>", `<script id="3dipl-public-asset" type="application/json">${JSON.stringify({ asset: model })}</script></body>`)
      : template }),
    (route) => route.fulfill({ json: { models: [], recommendations: { total: 0, hasMore: false } } }),
  ];
  const track = (request) => {
    if (/download-session|\/download\/session\//.test(new URL(request.url()).pathname)) mutations.push(request.url());
  };
  for (let index = 0; index < patterns.length; index += 1) await context.route(patterns[index], handlers[index]);
  page.on("request", track);
  try {
    for (const language of ["vi", "en"]) for (const theme of ["light", "dark"]) {
      await page.evaluate(({ language, theme }) => { localStorage.setItem("language", language); localStorage.setItem("3dipl-theme", theme); }, { language, theme });
      await page.goto(`${origin}/models`, { waitUntil: "domcontentloaded" });
      await page.locator(".marketSortControl").waitFor();
      assert.equal(await page.locator(".modelLoginGate").count(), 0);
      for (const bootstrap of [false, true]) {
        useBootstrap = bootstrap;
        const detail = `/models/qa-public-model?variant=corona&ref=qa-public&bootstrap=${Number(bootstrap)}`;
        await page.goto(origin + detail, { waitUntil: "domcontentloaded" });
        await page.locator(".marketDetailHero").waitFor();
        assert.match(await page.locator("h1").innerText(), /Public desk and chair/);
        const login = page.locator(".marketDetailActions a.primaryButton").first();
        await login.waitFor();
        const href = new URL(await login.getAttribute("href"), origin);
        assert.equal(href.pathname, "/api/auth/google");
        assert.equal(href.searchParams.get("returnTo"), "/models/qa-public-model");
        assert.match(await login.innerText(), language === "vi" ? /Đăng nhập/ : /Sign in/);
        assert.equal(await page.locator(".marketDetailHero").evaluate((el) => el.scrollWidth > el.clientWidth + 1), false);
        await page.waitForFunction(() => globalThis.document.title === "Public desk and chair | 3DIPL");
        assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), "https://3dipl.org/models/qa-public-model");
        assert.match(await page.locator('meta[name="robots"]').getAttribute("content"), /max-image-preview:large/);
        assert.equal(await page.locator('[id="3dipl-asset-schema"]').count(), 1);
        await page.screenshot({ path: path.join(screenshotRoot, `${viewport}-public-model-${language}-${theme}-${Number(bootstrap)}.png`), animations: "disabled" });
        await login.click();
        await page.waitForURL((url) => url.pathname === "/api/auth/google");
        assert.equal(oauthRequests.at(-1).searchParams.get("returnTo"), "/models/qa-public-model");
      }
      useBootstrap = false;
      await page.goto(`${origin}/plugin?ref=qa-menu`, { waitUntil: "domcontentloaded" });
      const menu = page.locator(".mobileMenuButton");
      if (await menu.isVisible() && await menu.getAttribute("aria-expanded") !== "true") await menu.click();
      await page.locator(".tabs button").first().click();
      await page.waitForURL((url) => url.pathname === "/models");
      await page.locator(".marketSortControl").waitFor();
      assert.equal(await page.locator('[id="3dipl-asset-schema"]').count(), 0);
    }
    assert.deepEqual(mutations, [], "Public preview must not request a download session or charge any balance");
    signedIn = true;
    await page.goto(`${origin}/models`, { waitUntil: "domcontentloaded" });
    await page.locator(".marketSortControl").waitFor();
    assert.equal(await page.locator(".marketSortControl select").inputValue(), "newest");
  } catch (error) {
    await page.screenshot({ path: path.join(screenshotRoot, `${viewport}-public-model-failure.png`), fullPage: true });
    throw error;
  } finally {
    page.off("request", track);
    for (let index = 0; index < patterns.length; index += 1) await context.unroute(patterns[index], handlers[index]);
    await page.evaluate(({ language, theme }) => {
      for (const [key, value] of [["language", language], ["3dipl-theme", theme]]) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    }, preferences);
    await page.goto(`${origin}/models`, { waitUntil: "domcontentloaded" });
  }
}
