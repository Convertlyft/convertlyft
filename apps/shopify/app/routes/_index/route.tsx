import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";

import { SHOPIFY_APP, SHOPIFY_APP_LISTING } from "@convertlyft/db/owner-words";

import styles from "./styles.module.css";

// App Store requirement 2.3.1: never ask for the shop domain. Shopify opens the
// app with ?shop=…; anything else is a visitor on the bare URL.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  if (url.searchParams.get("shop")) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }
  return null;
};

export default function Index() {
  return (
    <div className={styles.index}>
      <div className={styles.content}>
        <h1 className={styles.heading}>Convertlyft for Shopify</h1>
        <p className={styles.text}>
          Install Convertlyft from the Shopify App Store, then open it from your Shopify admin.
        </p>
        <p className={styles.text}>
          <a href={SHOPIFY_APP_LISTING}>{SHOPIFY_APP.listing}</a>
        </p>
        <p className={styles.text}>
          <a href="https://convertlyft.example">convertlyft.example</a>
        </p>
      </div>
    </div>
  );
}
