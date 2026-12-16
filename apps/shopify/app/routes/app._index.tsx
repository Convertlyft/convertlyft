import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useEffect } from "react";
import { createShopLinkToken } from "@convertlyft/db/shopify-link";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { claimReviewAsk, shopDataRequests, shopKpis, shopWorkspace } from "@convertlyft/db/shopify-install";
import { authenticate } from "../shopify.server";
import { db } from "../db.server";
import { ensurePixel } from "../pixel.server";
import { embedLink, readEmbedState } from "../theme.server";
import { PRICING } from "@convertlyft/db/owner-words";
import { pricingPlansUrl } from "../billing.server";
import { syncShopPlan } from "../plan-sync.server";
import { claimIfEligible, requestReview } from "../review-ask";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const driver = await db();
  const workspace = await shopWorkspace(driver, session.shop);
  const [embed, pixel, plan, dataRequests, kpis] = await Promise.all([
    readEmbedState(admin).catch(() => "unknown" as const),
    // Connects the checkout pixel if the shop has none (an install whose pixel step failed heals here).
    workspace ? ensurePixel(admin, workspace.publicKey) : Promise.resolve(null),
    // The plan Shopify reports, written to the account on every open (T16 option A).
    syncShopPlan(admin, session.shop).catch(() => null),
    shopDataRequests(driver, session.shop),
    shopKpis(driver, session.shop, new Date()),
  ]);
  // CVL-781: this load asks for a review only if it claimed the shop's one ask.
  const askReview = await claimIfEligible({ embed, firstEventAt: workspace?.firstEventAt }, () => claimReviewAsk(driver, session.shop));
  return {
    workspace,
    embed,
    pixel,
    embedUrl: embedLink(session.shop, process.env.SHOPIFY_API_KEY ?? ""),
    plan,
    plansUrl: pricingPlansUrl(session.shop, process.env.SHOPIFY_APP_HANDLE ?? "convertlyft"),
    dataRequests,
    kpis,
    askReview,
  };
};

// "Open full Convertlyft" (T15): a one-time link, minted only under this admin session, spent on
// convertlyft.example by whoever signs in there. In the fragment, so it reaches no server log or Referer.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const token = await createShopLinkToken(await db(), session.shop);
  return { url: `https://convertlyft.example/shopify/link#token=${token}` };
};

// App Bridge adds the session token to fetch inside the admin, so the export is fetched, then saved.
async function download(id: string) {
  const res = await fetch(`/app/data-requests/${id}`);
  if (!res.ok) return;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = `convertlyft-data-request-${id}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** "3 of 120 visits (2.5%)": a rate is never shown without what it is a share of. */
function share(part: number, whole: number) {
  if (whole === 0) return "No visits yet";
  return `${part} of ${whole} visits (${((part / whole) * 100).toFixed(1)}%)`;
}

function day(iso: string) {
  return new Date(iso).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export default function Index() {
  const { workspace, embed, pixel, embedUrl, plan, plansUrl, dataRequests, kpis, askReview } = useLoaderData<typeof loader>();
  const link = useFetcher<typeof action>();
  useEffect(() => {
    if (link.data?.url) window.open(link.data.url, "_blank", "noopener");
  }, [link.data]);
  useEffect(() => {
    if (askReview) void requestReview();
  }, [askReview]);

  if (!workspace) {
    return (
      <s-page heading="Convertlyft">
        <s-section>
          <s-paragraph>We are still setting up your workspace. Reload this page in a moment.</s-paragraph>
        </s-section>
      </s-page>
    );
  }

  return (
    <s-page heading="Convertlyft">
      <s-button slot="primary-action" onClick={() => link.submit({}, { method: "post" })}>
        Open full Convertlyft
      </s-button>
      {kpis && (
        <s-section heading={`Last ${kpis.days} days`}>
          <s-grid gridTemplateColumns="repeat(auto-fit, minmax(160px, 1fr))" gap="base">
            <s-box padding="base" border="base" borderRadius="base">
              <s-text color="subdued">People</s-text>
              <s-heading>{kpis.visitors}</s-heading>
            </s-box>
            <s-box padding="base" border="base" borderRadius="base">
              <s-text color="subdued">Visits</s-text>
              <s-heading>{kpis.sessions}</s-heading>
            </s-box>
            <s-box padding="base" border="base" borderRadius="base">
              <s-text color="subdued">Visits with a purchase</s-text>
              <s-paragraph>{share(kpis.converted_sessions, kpis.sessions)}</s-paragraph>
            </s-box>
            <s-box padding="base" border="base" borderRadius="base">
              <s-text color="subdued">Visits that hit an error</s-text>
              <s-paragraph>{share(kpis.errored_sessions, kpis.sessions)}</s-paragraph>
            </s-box>
          </s-grid>
        </s-section>
      )}
      <s-section heading="Turn on tracking">
        {embed === "on" ? (
          <s-badge tone="success">On in your live theme</s-badge>
        ) : (
          <s-stack gap="base">
            <s-paragraph>
              Convertlyft records visits through a small switch in your theme. Open the theme editor, make sure
              Convertlyft is switched on under App embeds, then save.
            </s-paragraph>
            <s-button variant="primary" href={embedUrl} target="_top">
              Open the theme editor
            </s-button>
            {embed === "unknown" && (
              <s-paragraph>We could not read your live theme's settings, so we cannot say yet whether it is on.</s-paragraph>
            )}
          </s-stack>
        )}
      </s-section>
      <s-section heading="Checkout">
        {pixel === true && <s-badge tone="success">Checkout tracking connected</s-badge>}
        {pixel === false && (
          <s-paragraph>Checkout tracking is not connected yet. Reopen the app from your Shopify admin to connect it.</s-paragraph>
        )}
        {pixel === null && <s-paragraph>We could not check your checkout tracking just now.</s-paragraph>}
      </s-section>
      <s-section heading="Visits">
        {workspace.firstEventAt ? (
          <s-badge tone="success">First visit recorded {day(workspace.firstEventAt)}</s-badge>
        ) : (
          <s-badge tone="neutral">Waiting for the first visit</s-badge>
        )}
      </s-section>
      <s-section heading="Your plan">
        <s-stack gap="base">
          {plan ? (
            <s-paragraph>
              <s-text type="strong">{plan.plan.name}</s-text>
              {plan.plan.visits ? ` · ${PRICING.visitsAMonth}: ${plan.plan.visits.toLocaleString("en-US")}` : ""}
              {plan.plan.plan === "pro" ? ` · ${plan.interval === "year" ? "yearly" : "monthly"}` : ""}
            </s-paragraph>
          ) : (
            <s-paragraph>We could not read your plan from Shopify just now.</s-paragraph>
          )}
          <s-paragraph>{PRICING.everything}. {PRICING.noSurprises}: Shopify asks you before any change to what you pay.</s-paragraph>
          <s-button href={plansUrl} target="_top">
            {PRICING.moveUp}
          </s-button>
          <s-paragraph>
            {PRICING.leaveAnyTime}: remove the Convertlyft app in your Shopify admin. That stops billing, and Shopify then asks us to
            delete your store's data.
          </s-paragraph>
        </s-stack>
      </s-section>
      {dataRequests.length > 0 && (
        <s-section heading="Customer data requests">
          <s-paragraph>
            When a customer asks Shopify for their data, we prepare what Convertlyft holds about them here. Send it to
            them; each file is deleted 30 days after it was made.
          </s-paragraph>
          <s-stack gap="small">
            {dataRequests.map((r) => (
              <s-stack key={r.id} direction="inline" gap="base" alignItems="center">
                <s-text>
                  Customer {r.customerId ?? "unknown"}, asked {day(r.receivedAt)}
                </s-text>
                {r.status === "ready" && <s-button onClick={() => download(r.id)}>Download</s-button>}
                {r.status === "waiting" && <s-badge tone="neutral">Being prepared</s-badge>}
                {r.status === "purged" && <s-badge tone="neutral">Deleted after 30 days</s-badge>}
              </s-stack>
            ))}
          </s-stack>
        </s-section>
      )}
      <s-section heading="Your workspace">
        <s-paragraph>
          This store sends its visits to the Convertlyft workspace <s-text type="strong">{workspace.name}</s-text>
          {workspace.siteUrl ? ` (${workspace.siteUrl})` : ""}.
        </s-paragraph>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
