import type { LoaderFunctionArgs } from "react-router";
import { SHOPIFY_APP, SHOPIFY_APP_LISTING } from "@convertlyft/db/owner-words";
import { login } from "../shopify.server";

import styles from "./_index/styles.module.css";

// The library's login path. With ?shop it is Shopify's own login: a redirect to the shop's admin to authorise.
// Without one there is nothing to sign into here, and the App Store never lets the app ask for the shop's domain
// (requirement 2.3.1), so the page points to the admin and the listing. Before this route the auth.$ catch-all called
// authenticate.admin() on this path, which the library refuses with a 500 (shopify-app-audit-1103.md).
// [removed when published: a note that named a real site or a private business detail]
// them to https://null/oauth/install (#2104 review). Normalised as login() does: no scheme, no trailing slash.
const SHOP = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const shop = (new URL(request.url).searchParams.get("shop") ?? "").replace(/^https?:\/\//i, "").replace(/\/$/, "");
  if (SHOP.test(shop)) await login(request); // throws its redirect; returns errors for a shop it refuses
  return null;
};

export default function Login() {
  return (
    <div className={styles.index}>
      <div className={styles.content}>
        <h1 className={styles.heading}>Convertlyft for Shopify</h1>
        <p className={styles.text}>{SHOPIFY_APP.openFromAdmin}</p>
        <p className={styles.text}>
          <a href={SHOPIFY_APP_LISTING}>{SHOPIFY_APP.listing}</a>
        </p>
      </div>
    </div>
  );
}
