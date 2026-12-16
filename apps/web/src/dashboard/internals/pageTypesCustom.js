/**
 * THE SITE'S OWN PAGE TYPES, READ ONCE PER SCREEN (Page types epic PT24): GET
 * /connect/page-types/custom, any member. The room's type menu and the SEO grid's drawer list them
 * under the built-in type each sits under; Settings → Your page types adds, renames and retires them.
 */
import { CONNECT_BASE } from './channels-logic';
import { useLiveJson } from './useLiveJson';

export const customTypesUrl = (ws) => `${CONNECT_BASE}/connect/page-types/custom?ws=${encodeURIComponent(ws)}`;

/** The live list, [] until it has loaded (or when it could not be read: the menu then offers the 17). */
export function useCustomTypes(ws) {
  const { data } = useLiveJson(ws ? customTypesUrl(ws) : null);
  return Array.isArray(data?.custom_types) ? data.custom_types : [];
}

/** `custom:<id>` → the id, else null. */
export const customIdOf = (type) => (typeof type === 'string' && /^custom:[0-9a-f-]{36}$/i.test(type) ? type.slice(7) : null);
