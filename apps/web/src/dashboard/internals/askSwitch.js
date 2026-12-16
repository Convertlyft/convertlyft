// ASK IS SWITCHED OFF (owner decision, 2026-09-28): it is hidden, not deleted.
// Every door in the dashboard and the widget reads this one switch. A build
// with VITE_ASK=1 brings them all back; the server's own half is
// CVL_ASK_ENABLED=1 (packages/db/src/ask-switch.ts).
//
// A function, not a constant, so a test can flip it with vi.stubEnv.
export const askEnabled = () => import.meta.env.VITE_ASK === '1';
