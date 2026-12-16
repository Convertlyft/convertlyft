import { register } from "@shopify/web-pixels-extension";
import { EVENT_MAP, ingestBody } from "./events";

const ENDPOINT = "https://convertlyft.example/api/ingest";

// Strict sandbox (a web worker): no DOM. Cookies are read through the pixel API;
// the tag sets cvl_visitor / cvl_sid on the store's own domain. We never read
// Shopify's cookies. Nothing in here may ever throw into a checkout.
register(({ analytics, browser, settings }) => {
  const workspaceKey = String(settings.accountKey ?? "");
  if (!workspaceKey) return;

  for (const name of Object.keys(EVENT_MAP)) {
    analytics.subscribe(name, async (event) => {
      try {
        const [visitor, sid] = await Promise.all([browser.cookie.get("cvl_visitor"), browser.cookie.get("cvl_sid")]);
        const body = ingestBody(event as never, workspaceKey, { visitor: visitor || null, sid: sid || null });
        if (!body) return;
        await fetch(ENDPOINT, {
          method: "POST",
          keepalive: true,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      } catch {
        // tracking must never break checkout
      }
    });
  }
});
