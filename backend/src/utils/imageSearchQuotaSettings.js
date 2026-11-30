import SiteSetting from "../models/SiteSetting.js";

export const IMAGE_SEARCH_QUOTA_FIELDS = {
  imageSearchFreeDailyLimit: { fallback: 10, min: 0, max: 100000 },
  imageSearchProDailyLimit: { fallback: 150, min: 0, max: 100000 },
};

export function validImageSearchLimit(value, field) {
  const range = IMAGE_SEARCH_QUOTA_FIELDS[field];
  if (!range || (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value)))) return false;
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount >= range.min && amount <= range.max;
}

export async function imageSearchDailyLimit(tier) {
  if (tier === "admin") return Number.MAX_SAFE_INTEGER;
  const field = tier === "member" ? "imageSearchProDailyLimit" : "imageSearchFreeDailyLimit";
  const settings = await SiteSetting.findOne({ key: "homepage" })
    .select(Object.keys(IMAGE_SEARCH_QUOTA_FIELDS).join(" ")).lean();
  return validImageSearchLimit(settings?.[field], field)
    ? Number(settings[field]) : IMAGE_SEARCH_QUOTA_FIELDS[field].fallback;
}
