import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import cookieParser from "cookie-parser";
import { useMemoryDb } from "../src/config/memoryStore.js";

useMemoryDb();
const { default: Settings } = await import("../src/models/SiteSetting.js");
const { default: User } = await import("../src/models/User.js");
const { default: Quota } = await import("../src/models/DailyImageSearchQuota.js");
const { default: DownloadQuota } = await import("../src/models/DailyDownloadQuota.js");
const { default: AuditLog } = await import("../src/models/AuditLog.js");
const { getSettings, updateSettings } = await import("../src/controllers/settingsController.js");
const { searchMarketplaceByImage } = await import("../src/controllers/marketplaceController.js");
const { adminUserQuota } = await import("../src/controllers/adminV1Controller.js");
const { imageSearchDailyLimit } = await import("../src/utils/imageSearchQuotaSettings.js");
const { vietnamDayKey } = await import("../src/utils/membershipService.js");
const { nextVietnamReset } = await import("../src/utils/subscriptionTime.js");
const { default: routes } = await import("../src/routes/settingsRoutes.js");
const { csrfProtection, issueCsrfToken } = await import("../src/middleware/csrf.js");

async function invoke(handler, req) {
  let status = 200, body, error;
  await handler(req, { status(value) { status = value; return this; }, json(value) { body = value; } }, value => { error = value; });
  return { status: error?.status || status, body, error };
}

async function configure(fields) {
  return Settings.findOneAndUpdate({ key: "homepage" }, { $set: fields }, { upsert: true, new: true });
}

function mockProvider(t) {
  const old = process.env.MARKETPLACE_IMAGE_SEARCH_URL;
  process.env.MARKETPLACE_IMAGE_SEARCH_URL = "https://quota-provider.example.test/query";
  t.after(() => { if (old === undefined) delete process.env.MARKETPLACE_IMAGE_SEARCH_URL; else process.env.MARKETPLACE_IMAGE_SEARCH_URL = old; });
  return t.mock.method(globalThis, "fetch", async () => Response.json({ matches: [] }));
}

const imageBody = { imageData: "data:image/png;base64,aW1hZ2U=" };
let sequence = 0;
const user = fields => User.create({ email: `image-quota-${++sequence}@example.test`, credit: 77, ...fields });
const search = (account, type = "model") => invoke(searchMarketplaceByImage, { user: account, body: imageBody, marketplaceAssetType: type });

test("legacy image quota settings retain 10/150 defaults and admin exemption", async () => {
  await Settings.deleteMany({});
  assert.equal(await imageSearchDailyLimit("free"), 10);
  assert.equal(await imageSearchDailyLimit("member"), 150);
  assert.equal(await imageSearchDailyLimit("admin"), Number.MAX_SAFE_INTEGER);
  await Settings.create({ key: "homepage" });
  const result = await invoke(getSettings, {});
  assert.equal(Object.hasOwn(result.body.settings, "imageSearchFreeDailyLimit"), false);
  const account = await user();
  assert.equal((await invoke(adminUserQuota, { params: { id: account._id } })).body.quota.imageSearch.limit, 10);
});

test("saving image limits is partial, strict, persistent and accepts explicit zero", async () => {
  await configure({ imageSearchFreeDailyLimit: 3, imageSearchProDailyLimit: 7, marketplaceModelCreditPrice: 15 });
  const saved = await invoke(updateSettings, { body: { imageSearchFreeDailyLimit: "0" } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.settings.imageSearchFreeDailyLimit, 0);
  assert.equal(saved.body.settings.imageSearchProDailyLimit, 7);
  assert.equal(saved.body.settings.marketplaceModelCreditPrice, 15);
  assert.equal(await imageSearchDailyLimit("free"), 0);
  for (const field of ["imageSearchFreeDailyLimit", "imageSearchProDailyLimit"]) {
    for (const value of [null, true, false, [], {}, "", " ", "1e3", "1.5", -1, 1.5, 100001, Infinity]) {
      const rejected = await invoke(updateSettings, { body: { imageSearchProDailyLimit: 9, [field]: value } });
      assert.equal(rejected.status, 400, `${field}: ${JSON.stringify(value)}`);
      assert.equal(rejected.body.code, "INVALID_IMAGE_SEARCH_LIMIT");
      assert.equal((await Settings.findOne({ key: "homepage" })).imageSearchProDailyLimit, 7);
    }
  }
});

test("custom Model/Scene limits preserve usage when raised, lowered or paused", async t => {
  const provider = mockProvider(t);
  await configure({ imageSearchFreeDailyLimit: 2, imageSearchProDailyLimit: 6 });
  const account = await user();
  await DownloadQuota.create({ userId: account._id, dayKey: vietnamDayKey(), tier: "free", count: 4 });
  assert.equal((await search(account)).body.imageSearch.remaining, 1);
  assert.equal((await search(account, "scene")).body.imageSearch.remaining, 0);
  assert.equal((await search(account)).status, 429);
  assert.equal(provider.mock.callCount(), 2);
  await invoke(updateSettings, { body: { imageSearchFreeDailyLimit: 4 } });
  assert.equal((await search(account)).body.imageSearch.remaining, 1);
  const detail = await invoke(adminUserQuota, { params: { id: account._id } });
  assert.deepEqual([detail.body.quota.imageSearch.used, detail.body.quota.imageSearch.limit], [3, 4]);
  await invoke(updateSettings, { body: { imageSearchFreeDailyLimit: 1 } });
  assert.equal((await search(account)).status, 429);
  await invoke(updateSettings, { body: { imageSearchFreeDailyLimit: 0 } });
  assert.equal((await search(await user())).status, 429);
  assert.equal(provider.mock.callCount(), 3);
  assert.equal((await Quota.findOne({ userId: account._id })).count, 3);
  assert.equal((await DownloadQuota.findOne({ userId: account._id })).count, 4);
  assert.equal((await User.findById(account._id)).credit, 77);
});

test("Subscription limits are separate, yesterday is ignored, and failed providers do not charge", async t => {
  mockProvider(t);
  await configure({ imageSearchFreeDailyLimit: 0, imageSearchProDailyLimit: 1 });
  const pro = await user({ proUntil: new Date(Date.now() + 10 * 86400000) });
  await Quota.create({ userId: pro._id, tier: "member", dayKey: vietnamDayKey(new Date(Date.now() - 86400000)), count: 999 });
  const result = await search(pro);
  assert.equal(result.body.imageSearch.limit, 1);
  assert.equal(result.body.imageSearch.remaining, 0);
  assert.equal(new Date(result.body.imageSearch.resetAt).getTime(), nextVietnamReset().getTime());
  assert.equal((await search(pro)).status, 429);
  assert.equal((await invoke(adminUserQuota, { params: { id: pro._id } })).body.quota.imageSearch.limit, 1);
  globalThis.fetch = async () => new Response("unavailable", { status: 503 });
  const another = await user({ proUntil: pro.proUntil });
  assert.equal((await search(another)).status, 502);
  assert.equal(await Quota.countDocuments({ userId: another._id }), 0);
});

test("admin is exempt from zero limits and concurrent searches cannot exceed the limit", async t => {
  mockProvider(t);
  await configure({ imageSearchFreeDailyLimit: 0, imageSearchProDailyLimit: 0 });
  const admin = await user({ role: "admin" });
  assert.equal((await search(admin)).body.imageSearch.limit, Number.MAX_SAFE_INTEGER);
  assert.equal(await Quota.countDocuments({ userId: admin._id }), 0);
  assert.equal((await invoke(adminUserQuota, { params: { id: admin._id } })).body.quota.imageSearch.limit, Number.MAX_SAFE_INTEGER);
  await configure({ imageSearchFreeDailyLimit: 1 });
  const account = await user();
  const results = await Promise.all([search(account), search(account)]);
  assert.deepEqual(results.map(x => x.status).sort(), [200, 429]);
  assert.equal((await Quota.findOne({ userId: account._id })).count, 1);
});

test("settings HTTP writes retain admin allowlist, 2FA, CSRF, audit and rate limiting", async t => {
  const keys = ["ADMIN_EMAILS", "ADMIN_2FA_REQUIRED", "CSRF_HMAC_SECRET"];
  const old = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { ADMIN_EMAILS: "quota-admin@example.test", ADMIN_2FA_REQUIRED: "true",
    CSRF_HMAC_SECRET: "quota-csrf-fixture-secret-at-least-32-characters" });
  t.after(() => { for (const [key, value] of Object.entries(old)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
  const app = express();
  app.use(express.json(), cookieParser(), (req, _res, next) => {
    const identity = req.get("x-test-identity");
    if (identity) req.user = { _id: "aaaaaaaaaaaaaaaaaaaaaaaa", role: identity === "user" ? "user" : "admin",
      email: identity === "outsider" ? "outsider@example.test" : "quota-admin@example.test", isTwoFactorEnabled: true };
    req.isAuthenticated = () => Boolean(req.user);
    req.jwtPayload = { is2FAVerified: identity !== "unverified" };
    next();
  });
  app.use(csrfProtection);
  app.get("/api/auth/csrf", issueCsrfToken);
  app.use("/api", routes);
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ message: error.message }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const csrf = await fetch(origin + "/api/auth/csrf");
  const headers = { "content-type": "application/json", cookie: csrf.headers.getSetCookie().at(-1).split(";")[0],
    "x-csrf-token": (await csrf.json()).csrfToken };
  const send = (identity, extra = {}) => fetch(origin + "/api/settings", { method: "POST",
    headers: { ...headers, "x-test-identity": identity, ...extra }, body: JSON.stringify({ imageSearchFreeDailyLimit: 23 }) });
  for (const [identity, status] of [["", 401], ["user", 403], ["outsider", 403], ["unverified", 403]]) {
    assert.equal((await send(identity)).status, status);
  }
  assert.equal((await send("admin", { "x-csrf-token": "bad" })).status, 403);
  const saved = await send("admin");
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).settings.imageSearchFreeDailyLimit, 23);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(await AuditLog.findOne({ action: "UPDATE_SETTINGS", "details.imageSearchFreeDailyLimit": 23 }));
  for (let i = 0; i < 19; i++) assert.equal((await send("admin")).status, 200);
  assert.equal((await send("admin")).status, 429);
});
