import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

/**
 * Basic-auth wall, OFF in production since 2026-08-12 (owner's call: the site
 * is open). The mechanism is kept, not deleted, because it is the tested way
 * back: set CONVERTLYFT_BASIC_USER + CONVERTLYFT_BASIC_PASS in the Vercel
 * environment and the wall returns on the next deploy. Unset — which is the
 * current state, and always was for local dev — it lets everything through.
 *
 * KNOW THIS BEFORE SWITCHING IT ON: the wall admits BROWSERS ONLY. There is one
 * Authorization header and the wall claims it, so an api-token caller (which
 * must send `Bearer cvl_pat_...`) and a `?workspace_key=sk_...` caller (which
 * sends no Authorization at all) are both refused below, before their route
 * ever runs — with a plain 401 challenge, not a machine-readable code. Turning
 * the wall on therefore takes every machine integration dark for as long as it
 * is up. The strip below fixes the BROWSER half only; nothing can fix the other
 * half while a single site-wide Basic wall is the mechanism.
 *
 * When it IS on, everything is protected EXCEPT the functionally-public
 * surfaces: the tracker script, the ingest endpoint (they run on customer
 * sites), the public funnel pages/API (token-gated by design), the practice
 * page, and the landing one-pager with its waitlist (S9: the landing stays
 * non-auth, or nobody outside the wall can ever ask for an invite).
 *
 * CVL-229 added `/api/auth/hooks/` to that list, and it is the sharpest entry
 * on it. GoTrue calls the Before User Created hook from its own servers with
 * no cookie and no Basic credential, from inside the transaction that would
 * create the user — and while the hook is enabled it cannot create one without
 * a verdict. So the wall going up would not merely take machine integrations
 * dark as the paragraph above says: it would stop ALL account creation,
 * including the first-time OAuth sign-in the hook exists to keep working, and
 * the cause would be two systems away from the symptom. The hook proves itself
 * with a standard-webhooks HMAC over the request bytes, so exempting it here
 * removes nothing — the wall was never what was authenticating it.
 */
/**
 * CVL-235 — six of these arrived late and the list did not grow with them.
 *
 * `/tracker.js` and `/api/ingest` were here from the start because someone saw
 * the class: a caller that is not a browser session cannot be asked for a
 * browser credential. Then the heatmap lane, the replay lane, the digest
 * unsubscribe link and the device-code endpoints shipped, each one written
 * down in `68-csrf-coverage.test.ts`'s EXEMPT map with a reason that says
 * exactly that — and none of them was added here. `319` now derives this list
 * from that one rather than trusting anybody to remember.
 *
 * Note this is NOT the trade-off documented above. That one is real and
 * unfixable here: the wall claims the single `Authorization` header, so a
 * `Bearer cvl_pat_…` caller goes dark whatever this list says. None of the six
 * competes for that header — two are static files, and the rest authenticate
 * in the payload or with a signed token in the URL.
 */
const PUBLIC_PREFIXES = [
  '/tracker.js',
  '/heatmap.js',
  '/replay.js',
  '/api/ingest',
  '/api/heatmap/ingest',
  '/api/replay/ingest',
  '/api/sourcemaps',
  '/api/digest/unsubscribe',
  // Exact paths, NOT the `/api/tokens/device/` directory. A review caught that
  // shortcut: the directory also holds `approve`, `deny` and `lookup`, which
  // are cookie-authenticated browser routes driven from `/app/device` — the
  // approve route's own docstring calls itself "Cookie-authenticated state
  // change" and names the attack it fears. Exempting the directory would have
  // put the page behind the wall and the endpoints it calls in front of it,
  // and auto-exempted every future route added here with nobody in the loop.
  '/api/tokens/device/code',
  '/api/tokens/device/token',
  // The seventh. CVL-15 registered this in the CSRF map — correctly, GitHub's
  // servers send no Origin and no cookie, and the X-Hub-Signature-256 HMAC
  // over the raw body is its whole credential — and did not add it here. That
  // is the same omission the six above are, arriving one merge after the
  // guard that was built to catch it, which is the argument for the guard.
  '/api/connect/github/webhook',
  // The eighth, and the only one that arrives BEFORE its routes do. Lane D
  // asked for it by NEEDS-FILE on CVL-180 (PR #77): that branch registers
  // `api/mcp` and `api/mcp/w/[workspaceId]` in the CSRF map, so `319` derives
  // them into this list and fails until the line exists. An MCP client is
  // software — it holds a bearer token and sends no Origin, which is the same
  // sentence as the webhook above, and it can hold a Basic credential no more
  // than GitHub's servers can. Classified by reading both route files at
  // `origin/lane-d-cvl-180-mcp-transport`, not by the path's name: both are
  // POST-only, both delegate to one `handleMcp`, and that function refuses a
  // request with no `Authorization` (`lib/mcp/transport.ts:192`) before
  // `resolvePrincipal` is called at :211 — so no cookie is read, and there is
  // no browser-reachable GET and no `?workspace_key=` acceptance.
  //
  // A PREFIX, and that is a widening I am NAMING rather than closing, because
  // it is the same shortcut the two entries above refuse. `/api/mcp/w/{id}`
  // [removed when published: a note that named a real site or a private business detail]
  // everything under `/api/mcp/` is exempt, including a route nobody has
  // written yet — the auto-exemption the device and connect entries exist to
  // prevent. What stands in for an exact path here is that the whole subtree
  // is ONE door with one ordering, plus two things that notice a route
  // breaking it: `68-csrf-coverage` refuses an exemption with no written
  // reason, and `352-mcp-transport` pins the refuse-before-resolve order. If a
  // route under `/api/mcp/` ever decides anything by cookie, this entry is
  // wrong and the test below is where that gets said.
  '/api/mcp',
  // CVL-259 — THE ADVERTISED PATHS, not just the implementation ones.
  //
  // Next runs middleware BEFORE route matching, and `beforeFiles` rewrites are
  // part of route matching. So the wall sees what the client asked for, never
  // where the rewrite sends it. Every entry above this line is a destination;
  // `/mcp` and the three below are the sources clients actually request, and
  // without them switching the wall back on would take the MCP server dark at
  // exactly the address its own RFC 9728 document advertises — answering an
  // agent with a Basic challenge it cannot satisfy — while `/api/mcp` kept
  // working. The three distribution files would go with it, and being readable
  // without a credential is their entire purpose.
  //
  // Found twice by Lane D, both times from the other side of a lane boundary
  // and recorded in `next.config.ts` rather than fixed here. `323` is what
  // stops there being a third time: it derives the pairing from
  // `next.config.ts`'s own rewrite tables, so a new advertised path that
  // forgets this list fails rather than goes quietly dark.
  //
  // `/mcp` is a PREFIX for the same reason `/api/mcp` above is, and it is the
  // [removed when published: a note that named a real site or a private business detail]
  // exact entry can express it. The subtree is one door with one ordering, it
  // refuses a request with no `Authorization` before any principal is
  // resolved, and it reads no cookie — so what is exempted here is exactly
  // what is exempted one line up, under the name a client uses for it.
  '/mcp',
  // Covers the path-inserted RFC 9728 form too — `isPublic` matches the entry
  // or the entry followed by a separator, and
  // `/.well-known/oauth-protected-resource/mcp` is the latter. One entry, both
  // documents, because clients try one or the other.
  '/.well-known/oauth-protected-resource',
  '/llms.txt',
  '/llms-full.txt',
  '/.well-known/convertlyft-capabilities.json',
  '/api/auth/hooks/',
  '/api/public/',
  '/f/',
  '/try/',
  '/_next/',
  '/favicon.ico',
  '/preview/',
];
/** Matched whole, never as a prefix — "/" as a prefix is the entire site. */
const PUBLIC_EXACT = ['/', '/api/waitlist'];

/**
 * CVL-235. A bare `startsWith` credits any path that merely BEGINS with an
 * entry's characters, which is how an exemption stops being an exemption:
 * `/api/ingest` admitted `/api/ingestion-secrets`, and `/tracker.js` admitted
 * `/tracker.json`. Neither route exists, so nothing was open — but the wall is
 * a security control and "it happens that nobody has added such a route" is
 * not the property we want from it. This is the same boundary bug the vendor
 * probe guard was written to avoid (CVL-230); it is easy to write twice.
 *
 * The match is now on whole path SEGMENTS: exactly the entry, or the entry
 * followed by a separator. Entries already ending in `/` are directories and
 * keep their prefix behaviour unchanged.
 */
function isPublic(pathname: string): boolean {
  if (PUBLIC_EXACT.includes(pathname)) return true;
  return PUBLIC_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(p.endsWith('/') ? p : `${p}/`),
  );
}

/**
 * CVL-209. Compares without short-circuiting on the first differing byte.
 *
 * `===` on strings returns as soon as two bytes differ, so the time it takes
 * to say "no" tracks how much of the secret the caller already had. A wall is
 * a low-value target and network jitter dominates the signal, so this is
 * hygiene rather than a live oracle — but the guard costs four lines and the
 * alternative is a comparison whose duration is a function of the secret.
 *
 * `crypto.timingSafeEqual` is Node-only and this file runs on the Edge
 * runtime, where the sync equivalent does not exist. So: accumulate a
 * difference over every byte of the longer string and fold the lengths in.
 * Runtime depends on the lengths, which the caller already chose and which
 * the request size leaks anyway — never on how many bytes matched.
 */
function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    // charCodeAt past the end is NaN, and NaN ^ x is 0 — which would make a
    // short string compare equal to a long one on the overrun. The length fold
    // above already forces a mismatch, and -1 keeps the per-byte work uniform.
    const ca = i < a.length ? a.charCodeAt(i) : -1;
    const cb = i < b.length ? b.charCodeAt(i) : -1;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

export function middleware(req: NextRequest): NextResponse | undefined {
  const user = process.env.CONVERTLYFT_BASIC_USER;
  const pass = process.env.CONVERTLYFT_BASIC_PASS;
  if (!user || !pass) return undefined; // wall off when unconfigured
  if (isPublic(req.nextUrl.pathname)) return undefined;

  const header = req.headers.get('authorization');
  if (header?.startsWith('Basic ')) {
    try {
      const decoded = atob(header.slice(6));
      const sep = decoded.indexOf(':');
      // CVL-209. Refuse a credential that is not a pair, BEFORE comparing
      // anything. With no colon `indexOf` returns -1, and the two slices then
      // change meaning underneath the check: `slice(0, -1)` is everything but
      // the last character and `slice(0)` is the whole string, so a credential
      // that is not a `user:pass` pair at all authenticates whenever the
      // configured password is the username plus one character.
      if (sep < 0) throw new Error('malformed credential');
      if (safeEqual(decoded.slice(0, sep), user) && safeEqual(decoded.slice(sep + 1), pass)) {
        // THE WALL CONSUMES ITS OWN HEADER. A browser repeats
        // `Authorization: Basic ...` on every request for the realm once
        // challenged, and no reader route is public here — so forwarding it
        // would reach lib/principal.ts, which answers any presented
        // Authorization that is not `Bearer <credential>` with a 401. The day
        // the wall was switched on, every reader route would have 401'd for
        // every user, cookie or not.
        //
        // Stripping is the fix rather than exempting `Basic` downstream: this
        // header has already been checked and spent here, it is never a
        // credential the principal resolver could serve, and leaving it in
        // place would mean two files having to agree forever on exactly which
        // Authorization values mean "the wall's, ignore it". Downstream keeps
        // the absolute rule — a presented Authorization is always answered on
        // its own terms.
        const forwarded = new Headers(req.headers);
        forwarded.delete('authorization');
        return NextResponse.next({ request: { headers: forwarded } });
      }
    } catch {
      // fall through to 401
    }
  }
  return new NextResponse('Authentication required', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="Convertlyft"' },
  });
}

export const config = {
  matcher: ['/((?!_next/static|_next/image).*)'],
};
