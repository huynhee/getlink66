const ORIGIN = "https://3dipl.org";

export function publicAssetBootstrap(assetType, slug) {
  try {
    const node = document.getElementById("3dipl-public-asset");
    const asset = node ? JSON.parse(node.textContent).asset : null;
    return asset?.assetType === assetType && asset.slug === slug ? asset : null;
  } catch { return null; }
}

function meta(selector, attributes) {
  let node = document.head.querySelector(selector);
  if (!node) { node = document.createElement("meta"); document.head.appendChild(node); }
  Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, value));
}

export function applyMarketplaceAssetSeo(asset, assetType) {
  const title = asset ? `${asset.title} | 3DIPL` : "Not Found | 3DIPL";
  const description = asset ? `${asset.title}. 3D ${assetType} on 3DIPL.${asset.platforms?.length ? ` Formats: ${asset.platforms.join(", ")}.` : ""}${asset.renderers?.length ? ` Renderers: ${asset.renderers.join(", ")}.` : ""}` : "This resource is not available.";
  document.title = title;
  meta('meta[name="description"]', { name: "description", content: description });
  meta('meta[name="robots"]', { name: "robots", content: asset ? "index, follow, max-image-preview:large" : "noindex, follow" });
  let canonical = document.head.querySelector('link[rel="canonical"]');
  if (!canonical) { canonical = document.createElement("link"); canonical.rel = "canonical"; document.head.appendChild(canonical); }
  const url = asset ? `${ORIGIN}/${assetType === "scene" ? "scenes" : "models"}/${encodeURIComponent(asset.slug)}` : `${ORIGIN}${window.location.pathname}`;
  canonical.href = url;
  const cover = asset?.coverImage?.url || "";
  const image = cover.startsWith("/media/covers/") ? ORIGIN + cover : `${ORIGIN}/3dipl-d.jpg`;
  for (const [property, content] of [["og:title", title], ["og:description", description], ["og:url", url], ["og:image", image]]) meta(`meta[property="${property}"]`, { property, content });
  for (const [name, content] of [["twitter:title", title], ["twitter:description", description], ["twitter:image", image]]) meta(`meta[name="${name}"]`, { name, content });
  document.getElementById("3dipl-asset-schema")?.remove();
  if (asset) {
    const schema = document.createElement("script");
    schema.id = "3dipl-asset-schema";
    schema.type = "application/ld+json";
    schema.textContent = JSON.stringify({ "@context": "https://schema.org", "@type": "WebPage", name: asset.title, description, url,
      ...(cover.startsWith("/media/covers/") ? { primaryImageOfPage: { "@type": "ImageObject", contentUrl: image, caption: asset.coverImage.alt || asset.title } } : {}),
    });
    document.head.appendChild(schema);
  }
}
