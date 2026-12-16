import { openDriver, type PgDriver } from "@convertlyft/db/driver";

// One pool per server instance, opened on first use (packages/db/src/driver.ts
// sizes it for Vercel functions).
let driver: Promise<PgDriver> | undefined;

export function db(): Promise<PgDriver> {
  driver ??= openDriver();
  return driver;
}
