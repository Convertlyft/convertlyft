import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';

/**
 * H10 (SPEED-SCALE-BUILD): Cloudflare Turnstile, shown only after the server asked for it (a
 * `captcha_required` refusal carrying the PUBLIC site key). Nothing loads from Cloudflare until then.
 * A token works once, so the parent remounts this (a new `key`) after every submit that used one.
 */
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading = null;

function loadTurnstile() {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => resolve(window.turnstile);
    s.onerror = () => {
      loading = null;
      reject(new Error('turnstile did not load'));
    };
    document.head.appendChild(s);
  });
  return loading;
}

export default function TurnstileBox({ siteKey, onToken }) {
  const ref = React.useRef(null);
  React.useEffect(() => {
    let live = true;
    let id = null;
    loadTurnstile()
      .then((t) => {
        if (!live || !ref.current || !t) return;
        id = t.render(ref.current, { sitekey: siteKey, callback: (token) => onToken(token), 'expired-callback': () => onToken(null) });
      })
      .catch(() => onToken(null));
    return () => {
      live = false;
      if (id !== null && window.turnstile) window.turnstile.remove(id);
    };
  }, [siteKey, onToken]);
  return <Box ref={ref} data-turnstile="" aria-label="Confirm you are a person" sx={{ minHeight: 65, display: 'flex', justifyContent: 'center' }} />;
}

TurnstileBox.propTypes = {
  /** The PUBLIC site key the server's refusal named. */
  siteKey: PropTypes.string.isRequired,
  /** Called with the token once the check passes, and with null when it expires or cannot load. */
  onToken: PropTypes.func.isRequired,
};
