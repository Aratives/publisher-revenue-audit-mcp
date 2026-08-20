/**
 * Shared same-domain content-page discovery used by the revenue audit and the
 * agentic readiness screen. Picks likely article/content links from homepage
 * HTML; it is a heuristic sample, not a crawl.
 */
export function discoverLikelyArticleUrls(html: string, origin: string): string[] {
  const matches = [...html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi)]
    .map((match) => match[1])
    .filter(Boolean);

  const urls: string[] = [];
  const seen = new Set<string>();
  for (const href of matches) {
    let url: URL;
    try {
      url = new URL(href, origin);
    } catch {
      continue;
    }
    if (url.origin !== origin) continue;
    if (url.pathname === "/" || url.pathname.length < 8) continue;
    if (/\.(jpg|jpeg|png|gif|webp|svg|css|js|pdf|zip)$/i.test(url.pathname)) continue;
    if (/(privacy|terms|contact|login|signup|subscribe|advertise|tag|category|author)/i.test(url.pathname)) continue;
    if (/\/\d{4}\/\d{1,2}\/|\/news\/|\/article\/|\/story\/|\/posts?\//i.test(url.pathname)) {
      const normalized = url.href.replace(/#.*$/, "");
      if (!seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    }
  }

  return urls;
}
