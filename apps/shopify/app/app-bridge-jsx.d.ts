import type {} from "@shopify/app-bridge-types";

// App Bridge declares its elements on the global JSX namespace; React 19 reads
// React.JSX. Polaris's elements already land there, App Bridge's nav does not.
declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "s-app-nav": globalThis.JSX.IntrinsicElements["s-app-nav"];
    }
  }
}
