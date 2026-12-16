import { adminFetch } from './api.js';

// react-admin's authProvider over the admin session (decisions doc §2, §3).
// Sign-in is a top-level navigation to the Google-only start route; the server
// decides everything else. An aal1 session is sent to the TOTP screen.

export const SIGN_IN_URL = '/api/admin/auth/start';

/** Where a failed check sends the browser: the TOTP screen or sign-in. */
export function redirectFor(error) {
  if (error?.code === 'mfa_required') return { redirectTo: '/mfa', logoutUser: false, message: false };
  return { redirectTo: '/login', message: false };
}

export function makeAuthProvider({ fetchImpl = fetch, navigate = (url) => window.location.assign(url) } = {}) {
  const me = () => adminFetch('/api/admin/me', { fetchImpl });
  return {
    async login() {
      navigate(SIGN_IN_URL);
      // The browser is leaving; never resolve into react-admin's own redirect.
      return new Promise(() => {});
    },
    async logout() {
      // react-admin also calls this when a screen is opened before TOTP is
      // done. A half-finished sign-in is sent to finish it, not ended.
      const who = await me().catch(() => null);
      if (who && who.aal !== 'aal2') return '/mfa';
      if (who) await adminFetch('/api/admin/auth/signout', { method: 'POST', body: {}, fetchImpl }).catch(() => {});
      return '/login';
    },
    async checkAuth() {
      let who;
      try {
        who = await me();
      } catch (error) {
        throw redirectFor(error);
      }
      if (who.aal !== 'aal2') throw redirectFor({ code: 'mfa_required' });
    },
    async checkError(error) {
      if (error?.status === 401 || error?.code === 'signed_out') throw redirectFor(error);
      if (error?.code === 'mfa_required') throw redirectFor(error);
    },
    async getIdentity() {
      const who = await me();
      return { id: who.email, fullName: who.email, role: who.role, aal: who.aal };
    },
    async getPermissions() {
      return (await me()).role;
    },
  };
}
