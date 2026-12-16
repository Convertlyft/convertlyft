import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Snackbar from '@mui/material/Snackbar';
import { connectCall } from '../internals/connect-call';
import { overrideChip, promoStatusFromSearch, signupToast } from '../internals/promo-logic';
import { dismissWelcome, welcomeLine } from '../internals/trial-welcome';

/** This browser's localStorage, or null where there is none (welcomeDismissed reads null as "not dismissed"). */
const browserStorage = () => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } };

// THE APP-WIDE PROMO LINES (admin A3; §10: Dropbox's trial bar, and the
// code-applied toast after a `?promo=` sign-up).
//
// A MINIMAL LOCAL BANNER. Decisions §9 plans one shared app-shell banner
// (`account_notices`, slice A7) for paused, suspended, trial, promo and amend
// notices; it is not on master yet, so this renders its own line and should
// move onto that component when A7 lands. Owner-only, like the billing read it
// comes from: a member gets a 403 there and sees nothing here.

function stripPromoStatus() {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('promo_status')) return;
    url.searchParams.delete('promo_status');
    window.history.replaceState(window.history.state, '', url.toString());
  } catch {
    // Leaving it in the address costs nothing but a second toast on reload.
  }
}

export default function PromoNotice({ ws, onNavigate, mayBill = true }) {
  const [status] = React.useState(() => (typeof window === 'undefined' ? null : promoStatusFromSearch(window.location.search)));
  const [data, setData] = React.useState(null);
  const [toast, setToast] = React.useState(null);

  React.useEffect(() => {
    let cancelled = false;
    setData(null);
    if (!ws || !mayBill) return undefined; // CVL-388 S7: the billing right only (internals/seat.js)
    connectCall(`/connect/billing/promos?ws=${ws}`).then((res) => {
      if (!cancelled && res.status === 200) setData(res.body);
    });
    return () => {
      cancelled = true;
    };
  }, [ws, mayBill]);

  React.useEffect(() => {
    if (!status) return;
    // Wait for the list on 'applied', so the toast says what was applied.
    if (status === 'applied' && data === null) return;
    setToast(signupToast(status, data?.promotions));
    stripPromoStatus();
  }, [status, data]);

  const chip = overrideChip(data?.override);
  // CVL-640: a reverse trial's welcome, once per trial in this browser, in the bar's place while it shows.
  const [closed, setClosed] = React.useState(false);
  const welcome = closed ? null : welcomeLine(data?.override, { storage: browserStorage() });
  const closeWelcome = () => { dismissWelcome(browserStorage(), data?.override?.ends_at); setClosed(true); };
  return (
    <>
      {welcome ? (
        <Alert severity="info" sx={{ mb: 2 }} onClose={closeWelcome}>
          {welcome}
        </Alert>
      ) : chip?.bar ? (
        <Alert
          severity="info"
          sx={{ mb: 2 }}
          action={<Button size="small" color="inherit" onClick={() => onNavigate?.('billing')}>Billing</Button>}
        >
          {chip.bar}
        </Alert>
      ) : null}
      <Snackbar open={Boolean(toast)} autoHideDuration={8000} onClose={() => setToast(null)} anchorOrigin={{ vertical: 'top', horizontal: 'center' }}>
        {toast ? (
          <Alert severity={toast.severity === 'win' ? 'success' : 'warning'} onClose={() => setToast(null)}>
            {toast.text}
          </Alert>
        ) : <span />}
      </Snackbar>
    </>
  );
}

PromoNotice.propTypes = {
  onNavigate: PropTypes.func,
  ws: PropTypes.string,
  mayBill: PropTypes.bool,
};
