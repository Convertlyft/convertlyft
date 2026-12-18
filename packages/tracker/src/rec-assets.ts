// E12 (SPEED-SCALE-BUILD) — the recorded page's assets through the app's proxy. Pure, so it is
// tested without the player.

export interface AssetProxy {
  origin: string;
  ws: string;
  token: string;
}

/**
 * The origins a parent may name for the proxy: an https site (the app), or this machine over http (a workbench on
 * localhost, whose own /api/replay/asset serves the same answers). Anything else loads the recording's assets directly.
 */
export const assetOriginOk = (origin: unknown): origin is string =>
  typeof origin === 'string' && (/^https:\/\/[\w.-]+$/.test(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin));

/**
 * E12: an image, stylesheet or font of the recorded page, through our proxy (the site may refuse
 * other origins, and a stored stylesheet survives a redesign). data: and blob: stay as they are.
 */
export function proxied(link: string, pageUrl: string, a: AssetProxy | null): string {
  if (!a || !link || /^(data|blob):/i.test(link)) return link;
  let absolute: string;
  try {
    absolute = new URL(link, pageUrl).toString();
  } catch {
    return link;
  }
  if (!/^https?:/i.test(absolute)) return link;
  return `${a.origin}/api/replay/asset?${new URLSearchParams({ ws: a.ws, t: a.token, u: absolute }).toString()}`;
}
