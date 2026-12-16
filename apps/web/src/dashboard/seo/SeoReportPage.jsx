import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { hostOf } from './labels';
import { brandLook, reportTitle } from '../../report/brand';
import { REPORT_PRINT_CSS, loadReport, reportSource, roomLink, unlockReport } from './report-page';
import SeoReport from './SeoReport';

/**
 * THE REPORT PAGE (SEO-1 story 30) — what a share link opens, and where the
 * client-ready PDF is printed from. Its own Vite entry (report.html), so it
 * loads no dashboard shell and no sign-in gate: a stranger with a link sees the
 * report and two controls, nothing else.
 *
 * WHITE-LABEL (story 31). The page is the agency's: its name, logo and colours
 * in a header that prints with the report, its name in the tab's title and
 * its logo as the tab's icon. And nothing of ours, with a brand or without:
 * no name, logo, link or asset of Convertlyft's anywhere on screen or paper
 * (tests/seo-white-label-page.test.ts scans both). A link with a password asks
 * for it here, under the agency's header, before anything of the report loads.
 *
 * Which report, from where, and the print sheet: report-page.js. The colours:
 * brand.js. The report: SeoReport.jsx, the room's components on one crawl.
 */

/** One sentence per state that is not a report. Nothing here says WHY a link
 *  opens nothing: unknown, withdrawn and expired read the same to a stranger. */
const STATE_LINES = {
  loading: 'Reading the report.',
  gone: 'This link does not open a report. It may have been withdrawn, or it may have expired: ask the person who '
    + 'sent it for a new one.',
  'signed-out': 'Sign in as a member of this workspace to see its report.',
  // CVL-388 S28: every share link answers 410. This line names nobody: on an agency's host it is all there is
  // (white label). On our own host the page adds the sign-in line below instead (signInHref).
  'switched-off': 'This link no longer opens a report. Ask the person who sent it for access.',
  none: 'There is no finished crawl to report on yet. Crawl the site from the SEO room, then open the report again.',
  error: 'The report could not be read just now. Try again in a minute.',
  // The owner's door refuses what a link's create refuses (report-page.js notPrintable).
  list: 'The newest crawl is a list crawl: it read only the addresses on its list, so it is not a report of the '
    + 'site. Crawl the site from the SEO room, then open the report again.',
  'login-failed': 'The newest crawl could not log in to the site, so it read no page and there is no report to print.',
  'not-final': 'This crawl’s score is not final yet: the facts Google holds about its pages are still being added, '
    + 'and they can change it. Open the report again once they are in.',
};

/** The agency's header: its logo and name, on its main colour. Nothing when no
 *  brand is set — never a header of ours in its place. */
export function BrandHeader({ brand }) {
  const look = brandLook(brand);
  if (!look || (!look.name && !look.logo && !look.band)) return null;
  return (
    <Box
      component="header"
      data-report-brand=""
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        px: look.band ? 2.5 : 0,
        py: look.band ? 2 : 0,
        mb: 1,
        borderRadius: 1,
        bgcolor: look.band?.bg ?? 'transparent',
        color: look.band?.fg ?? 'text.primary',
        minHeight: 48,
        // The band prints as it shows (the report's own sheet does the same).
        WebkitPrintColorAdjust: 'exact',
        printColorAdjust: 'exact',
      }}
    >
      {look.logo ? (
        // The name beside it says whose it is; alone, it is announced as a logo.
        <Box component="img" src={look.logo} alt={look.name ? '' : 'Logo'} sx={{ maxHeight: 48, maxWidth: 200, objectFit: 'contain' }} />
      ) : null}
      {look.name ? (
        <Typography component="p" sx={{ fontSize: 20, fontWeight: 600, overflowWrap: 'anywhere', color: 'inherit' }}>
          {look.name}
        </Typography>
      ) : null}
    </Box>
  );
}

BrandHeader.propTypes = { brand: PropTypes.object };

/** The page's one button, in the agency's accent colour when it set one. */
function BrandButton({ brand, ...props }) {
  const button = brandLook(brand)?.button;
  const sx = button
    ? { bgcolor: button.bg, color: button.fg, '&:hover': { bgcolor: button.bg, color: button.fg, filter: 'brightness(0.92)' } }
    : undefined;
  return <Button variant="contained" sx={sx} {...props} />;
}

BrandButton.propTypes = { brand: PropTypes.object };

/**
 * A link with a password: one field, one button, and why it is asking.
 *
 * FOR A SCREEN READER TOO. A wrong password or a lock is said as the field's
 * own helper text (so the field is described by it) in an alert (so it is
 * announced), and focus goes back to the field. The field is read-only, not
 * disabled, while a guess is out, so focus is never thrown away. A lock does
 * not disable the form either: the server keeps answering 429 until its
 * window ends, and then the right password simply works — no reload needed.
 */
export function PasswordForm({ state, brand, wrong = false, minutes = null, busy = false, onUnlock }) {
  const [password, setPassword] = React.useState('');
  const field = React.useRef(null);
  const locked = state === 'locked';
  const problem = locked
    ? `Too many wrong passwords for this link. Try again${minutes ? ` in ${minutes} minutes` : ' later'}.`
    : wrong
      ? 'That password is not right. Check it and try again.'
      : null;
  return (
    <Box
      component="form"
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || password === '') return;
        await onUnlock?.(password);
        // Still asking (wrong, or locked): back to the field, whose alert says why.
        field.current?.focus();
      }}
    >
      <Stack spacing={2} sx={{ maxWidth: 420 }}>
        {/* h4 is this page's h1 (REPORT_TYPOGRAPHY): the page's one heading. */}
        <Typography variant="h4">This report needs a password.</Typography>
        <Typography variant="body1" data-empty-reason="">Enter the password you were sent with the link.</Typography>
        <TextField
          type="password"
          label="Password"
          autoComplete="off"
          size="small"
          value={password}
          inputRef={field}
          error={problem !== null}
          helperText={problem ?? ' '}
          slotProps={{ htmlInput: { readOnly: busy }, formHelperText: problem ? { role: 'alert' } : {} }}
          onChange={(event) => setPassword(event.target.value)}
        />
        <Box>
          <BrandButton brand={brand} type="submit" disabled={password === ''}>Open the report</BrandButton>
        </Box>
      </Stack>
    </Box>
  );
}

PasswordForm.propTypes = {
  state: PropTypes.oneOf(['password', 'locked']).isRequired,
  brand: PropTypes.object,
  wrong: PropTypes.bool,
  minutes: PropTypes.number,
  busy: PropTypes.bool,
  onUnlock: PropTypes.func,
};

/** The page, for whichever state it is in. Printing and unlocking are the caller's. */
export function SeoReportView({
  state, report = null, brand = null, roomHref = null, signInHref = null, onPrint, onUnlock, wrong = false, minutes = null, busy = false,
}) {
  return (
    <Box component="main" data-report-page="" sx={{ maxWidth: 960, mx: 'auto', px: { xs: 2, sm: 3 }, py: 3 }}>
      <style>{REPORT_PRINT_CSS}</style>
      <BrandHeader brand={brand} />
      {state === 'ready' && report ? (
        <Stack spacing={2}>
          <Stack
            data-report-chrome=""
            direction="row"
            spacing={2}
            sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}
          >
            <Typography variant="body2" sx={{ color: 'text.secondary', flexGrow: 1 }}>
              {roomHref
                ? 'The report a share link opens: one crawl, read-only. Save it as a PDF to send it on.'
                : 'A read-only report of one crawl of this site.'}
            </Typography>
            {roomHref ? <Link href={roomHref} variant="body2">Back to the SEO room</Link> : null}
            <BrandButton brand={brand} onClick={onPrint}>Save as PDF</BrandButton>
          </Stack>
          <SeoReport report={report} />
        </Stack>
      ) : state === 'password' || state === 'locked' ? (
        <PasswordForm state={state} brand={brand} wrong={wrong} minutes={minutes} busy={busy} onUnlock={onUnlock} />
      ) : state === 'switched-off' && signInHref ? (
        <Typography variant="body1" data-empty-reason="">
          Links that open without signing in are switched off.{' '}
          <Link href={signInHref}>Sign in to see this site’s report</Link>.
        </Typography>
      ) : (
        <Typography variant="body1" data-empty-reason="">{STATE_LINES[state] ?? STATE_LINES.error}</Typography>
      )}
    </Box>
  );
}

SeoReportView.propTypes = {
  /** loadReport()'s state, or 'loading'. */
  state: PropTypes.string.isRequired,
  report: PropTypes.object,
  /** The agency's brand (S31), or null. */
  brand: PropTypes.object,
  /** The owner's door only: the room's Site crawl tab, to go back to. A share
   *  link's page has no way into the app. */
  roomHref: PropTypes.string,
  /** Our own host only: where a dead link's sign-in goes (an agency's host gets none). */
  signInHref: PropTypes.string,
  onPrint: PropTypes.func,
  onUnlock: PropTypes.func,
  wrong: PropTypes.bool,
  minutes: PropTypes.number,
  busy: PropTypes.bool,
};

/** The tab's icon: the agency's logo, or none at all (report.html declares an
 *  empty one so the browser never asks the host for a favicon of ours). */
function setTabIcon(href) {
  const icon = document.querySelector('link[rel="icon"]');
  if (icon && href) icon.setAttribute('href', href);
}

export default function SeoReportPage() {
  const source = React.useMemo(() => reportSource(window.location), []);
  const [loaded, setLoaded] = React.useState({ state: 'loading' });
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    let cancelled = false;
    loadReport(source).then((next) => {
      if (!cancelled) setLoaded(next);
    });
    return () => {
      cancelled = true;
    };
  }, [source]);
  React.useEffect(() => {
    document.title = reportTitle(hostOf(loaded.report?.summary?.run?.startUrl ?? ''), loaded.brand);
    setTabIcon(brandLook(loaded.brand)?.logo);
  }, [loaded]);
  const unlock = async (password) => {
    setBusy(true);
    const next = await unlockReport(source.token, password);
    setBusy(false);
    // A wrong guess keeps the brand the first read brought.
    setLoaded({ ...next, brand: next.brand ?? loaded.brand ?? null });
  };
  return (
    <SeoReportView
      state={loaded.state}
      report={loaded.report ?? null}
      brand={loaded.brand ?? null}
      wrong={loaded.wrong === true}
      minutes={loaded.minutes ?? null}
      busy={busy}
      roomHref={source?.kind === 'room' ? roomLink(import.meta.env.BASE_URL, source.ws) : null}
      // The 410 names no site, so sign-in lands on the app's own start (a site picker for an owner with several);
      // a #/<page> link without ?ws= would open the default site (workspace-links-guard).
      signInHref={loaded.signIn ? import.meta.env.BASE_URL : null}
      onPrint={() => window.print()}
      onUnlock={unlock}
    />
  );
}
