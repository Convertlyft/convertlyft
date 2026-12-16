// Saving the site address — the one save path for the setup wizard's first
// step and for Settings (MVP-LAUNCH S5).
//
// PATCH /api/workspaces/<id> is the archived route production serves
// (.archive/web/app/api/workspaces/[id]/route.ts). It authorizes on the
// `__Host-cvl_account` cookie and the `connections` right, so the dashboard — which
// never mints a `cvl_session` — can call it as it is. WHAT A SITE ADDRESS IS
// stays the server's decision (its normalizer also refuses private addresses);
// the text is sent as typed and this module only turns a refusal into a
// sentence. Pure over fetch, pinned by apps/web/tests/site-address.test.ts.

/** The same rule the route enforces: the Owner, or a seat with `connections`. */
export function canEditSiteAddress(you) {
  return you?.role === 'owner' || (you?.rights ?? []).includes('connections');
}

/** { ok: true, siteUrl } on 200, else { ok: false, message }. Never throws. */
export async function saveSiteAddress(ws, raw, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(`/api/workspaces/${ws}`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ site_url: String(raw ?? '') }),
    });
  } catch {
    return { ok: false, message: 'We could not reach Convertlyft just now, so the address was not saved. Try again.' };
  }
  const body = await res.json().catch(() => null);
  if (res.status === 200) return { ok: true, siteUrl: body?.site_url ?? null };
  if (res.status === 400 && body?.errors?.[0]?.message) {
    return { ok: false, message: `The site address ${body.errors[0].message}.` };
  }
  if (res.status === 401) {
    return { ok: false, message: 'You are signed out, so the address was not saved. Sign in again, then save it.' };
  }
  if (res.status === 403) {
    return {
      ok: false,
      message: 'Only the owner, or someone the owner has allowed to manage connections, can change the site address.',
    };
  }
  return { ok: false, message: 'The address was not saved. Try again.' };
}
