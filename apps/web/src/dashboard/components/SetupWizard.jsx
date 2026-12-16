import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import { connectCall } from '../internals/connect-call';
import { pushOutcome } from '../internals/install-ways';
import { hostOf, readFailure, stepSubs, visitState } from '../internals/setup-visit';
import { saveSiteAddress } from '../internals/site-address';
import { useFirstVisit } from '../internals/useFirstVisit';
import { WIZARD_STEPS, crawlNoteOf, firstCrawlFor, landingStep, rememberSkipped, skippedStep, stepsDone, wrongKey } from '../internals/wizard-logic';
import { roomAction } from '../seo/room/api';
import { guessCountry } from '../seo/market-guess';
import { SEO_ROOM as W } from '../../../../../packages/db/src/owner-words';
import SetupConnectAi from './setup/SetupConnectAi';
import SetupResults from './setup/SetupResults';
import SetupSite from './setup/SetupSite';
import SetupStepper from './setup/SetupStepper';
import SetupTag from './setup/SetupTag';
import SetupVisit from './setup/SetupVisit';
import SetupWhatCounts from './setup/SetupWhatCounts';
import FirstAuditLine from './LazyFirstAuditLine'; // CVL-500 B: loaded on demand (bundle budget)
import { useFirstData } from './HomeGuide';

// SETUP — Your site → Add the tag → First visit (MVP-LAUNCH S5; redesigned by
// the app audit 2026-09-30, 01-first-day/setup).
//
// It takes a new owner from no site address to the first real page view from
// [removed when published: a note that named a real site or a private business detail]
// page views that reached us — not from a check somebody pressed. The check is
// a diagnostic line under that proof.
//
// NOTHING IS GUESSED WHILE READING. Until the tag read answers (and detect and
// the page views, where they decide the step) the stepper and card are
// placeholders: no empty address field, no step marked. A refused or failed
// read is said in one amber line and is never shown as "no address".
//
// NOBODY IS TRAPPED HERE. Every step is a button in the stepper, every step
// but the last has "Skip for now", and the side menu is still on screen. Ticks
// are computed from real state only, so skipping never marks a step done.
//
// THE MOMENT IT WORKS IS ON SCREEN (review 2026-11-12). The first event that
// arrives while Add the tag is open moves the wizard to First visit by itself,
// and every step change starts at the top with focus on the step's heading —
// the status line under a long step was below the fold on every phone. Then,
// and only then, the wizard offers "Connect your AI" (owner, 2026-11-12).

const CAPTION = 'Three steps. Skip any of them — Home lists what is left.';

/** localStorage can throw on access alone; the logic swallows an undefined. */
const browserStorage = () => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};

const next = (id, by) => WIZARD_STEPS[Math.min(Math.max(WIZARD_STEPS.findIndex((s) => s.id === id) + by, 0), 2)].id;

export default function SetupWizard({ ws, wsName, onNavigate }) {
  const [attempt, setAttempt] = React.useState(0);
  const [tagRes, setTagRes] = React.useState(null);
  const [detectRes, setDetectRes] = React.useState(null);
  const [step, setStep] = React.useState(null);
  const [tab, setTab] = React.useState(null);
  const [address, setAddress] = React.useState('');
  // S4 (owner ruling 2026-10-15 Q5): where the customers are — filled from the address until the owner picks.
  const [pickedCountry, setPickedCountry] = React.useState(null);
  const guessed = guessCountry(address);
  const country = pickedCountry ?? guessed?.code ?? '';
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState(null);
  const [reading, setReading] = React.useState(false);
  const [check, setCheck] = React.useState(null);
  const [checkRefused, setCheckRefused] = React.useState(false);
  const [checkFailed, setCheckFailed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [push, setPush] = React.useState(null);
  const [pushing, setPushing] = React.useState(false);
  const [crawlNote, setCrawlNote] = React.useState({ refusal: null, fallback: null });
  const [crawlTick, setCrawlTick] = React.useState(0); // CVL-500 B: read the crawl's state again once it started
  const { pageViews, live } = useFirstVisit(ws);
  // HOME-FIRST-DATA-LIVE, in the wizard: while Add the tag or First visit is on screen and no page
  // view has reached the 10-second read, /install-live every 2 s — any visitor, the owner's own included.
  const watching = step === 'tag' || step === 'visit';
  const noViewsYet = ['waiting', 'bot_filtered_only'].includes(visitState(pageViews));
  const first = useFirstData(ws, { firstDay: watching && noViewsYet, dismissed: !watching });
  // Something has reached us: the live switch's event, or a page view in the last day.
  const arrived = first?.state === 'live' || visitState(pageViews) === 'sending';
  const tagLive = arrived || visitState(pageViews) === 'silent';
  const [aiOpen, setAiOpen] = React.useState(false);
  const top = React.useRef(null);
  const card = React.useRef(null);

  React.useEffect(() => {
    let cancelled = false;
    setTagRes(null);
    setDetectRes(null);
    setStep(null);
    setTab(null);
    setSaveError(null);
    setCheck(null);
    setCheckRefused(false);
    setCheckFailed(false);
    setPush(null);
    // No workspace yet (first render after sign-in): no read, as useSetupRedirect.
    if (!ws) return undefined;
    connectCall(`/connect/install/tag?ws=${ws}`).then((res) => !cancelled && setTagRes(res));
    // The read that measures the site; it can take seconds, and only decides the step when the tag is not seen.
    connectCall(`/connect/install/detect?ws=${ws}`).then((res) => !cancelled && setDetectRes(res));
    return () => {
      cancelled = true;
    };
  }, [ws, attempt]);

  const failure = readFailure(tagRes?.status);
  const tag = tagRes?.status === 200 ? tagRes.body : null;
  // undefined = not answered yet, null = failed: a failed read decides nothing.
  const detect = reading || detectRes === null ? undefined : detectRes.status === 200 ? detectRes.body : null;
  const siteUrl = tag?.site_url ?? null;
  const landing = tag && !failure ? landingStep({ siteUrl, detect, pageViews, tagSkipped: skippedStep(ws, browserStorage(), 'tag') }) : null;

  // Open once, on the step the workspace is really on; after that the owner moves.
  React.useEffect(() => {
    if (step !== null || !landing) return;
    setStep(landing);
    setAddress(siteUrl ?? '');
  }, [step, landing, siteUrl]);

  // The first arrival while Add the tag is open moves on by itself. Only the change counts: an owner who came back
  // to this step with the tag already sending stays where they chose to be.
  const waited = React.useRef(false);
  React.useEffect(() => {
    if (step !== 'tag') {
      waited.current = false;
      return;
    }
    if (waited.current && arrived) setStep('visit');
    waited.current = !arrived;
  }, [step, arrived]);

  // A new step starts at its top, with focus on its heading — not where the last step's button was.
  const shown = React.useRef(null);
  React.useEffect(() => {
    if (shown.current && step && shown.current !== step) {
      top.current?.scrollIntoView?.({ block: 'start' });
      card.current?.querySelector('h3')?.focus({ preventScroll: true });
    }
    shown.current = step;
  }, [step]);

  const go = (id) => setStep(id);
  const skip = () => {
    rememberSkipped(ws, browserStorage(), step);
    setStep((s) => next(s, 1));
  };
  const home = () => {
    // Without an address the wizard would open again on Home.
    if (!siteUrl) rememberSkipped(ws, browserStorage());
    onNavigate?.('home');
  };

  const save = async (event) => {
    event?.preventDefault();
    setSaving(true);
    setSaveError(null);
    const previous = siteUrl;
    const result = await saveSiteAddress(ws, address);
    setSaving(false);
    if (!result.ok) return setSaveError(result.message);
    // PageFlows A4: the SEO crawl needs no tag, so it starts with the saved site.
    // S4: the country confirmed with the site is the SEO market (phones), before the first crawl,
    // so its keywords never wait.
    if (country && result.siteUrl) {
      const base = { location_code: Number(country), language_code: 'en', device: 'mobile' };
      const domain = hostOf(result.siteUrl);
      await roomAction('set-rank-targets', ws, { ...base, domain, keywords: [], depth: 100 });
      await roomAction('set-primary-market', ws, base);
    }
    if (firstCrawlFor(previous, result.siteUrl)) {
      void roomAction('run-audit', ws, {}).then((r) => { setCrawlNote(crawlNoteOf(r)); setCrawlTick((n) => n + 1); });
    }
    setTagRes((prev) => ({ ...(prev ?? { status: 200 }), body: { ...(prev?.body ?? {}), site_url: result.siteUrl } }));
    setAddress(result.siteUrl ?? '');
    setCheck(null);
    if (!result.siteUrl) return undefined; // cleared: stay, and say nothing we did not do
    // Detect takes no address — it reads the one that was just stored.
    setStep('tag');
    setReading(true);
    const res = await connectCall(`/connect/install/detect?ws=${ws}`);
    setDetectRes(res);
    setReading(false);
    return undefined;
  };

  const runCheck = async () => {
    setStep('visit');
    setBusy(true);
    setCheckRefused(false);
    setCheckFailed(false);
    const res = await connectCall('/connect/install/check', { method: 'POST', body: { ws } });
    setBusy(false);
    if (res.status === 200) setCheck(res.body);
    else if (res.status === 401 || res.status === 403) setCheckRefused(true);
    else setCheckFailed(true);
  };

  // The call the Connections page makes, here, so the owner never leaves the step for it.
  const runPush = async () => {
    setPushing(true);
    setPush(null);
    const res = await connectCall('/connect/github/push', { method: 'POST', body: { ws } });
    setPushing(false);
    setPush(pushOutcome(res.status, res.body));
  };

  const host = hostOf(siteUrl);
  const name = tag?.workspace_name ?? wsName;
  const reads = { siteUrl, detect, pageViews, live: first?.state === 'live' };

  return (
    // scrollMarginTop: more than the page header above this box, so a step change lands on the very top of the page
    // (80 cut the header in half on a desktop screen), whatever element scrolls.
    <Box ref={top} sx={{ width: '100%', maxWidth: { sm: '100%', md: '900px' }, scrollMarginTop: 200 }}>
      <Box component="header" sx={{ mb: 2 }}>
        <Typography component="h2" variant="h6">{step && name ? `Set up ${name}` : 'Set up'}</Typography>
        {!failure && (
          <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: 'text.secondary' }}>
            {step && host ? `${host} · ${CAPTION}` : CAPTION}
          </Typography>
        )}
      </Box>

      {failure ? (
        <Alert
          severity="warning"
          action={(
            <Button variant="outlined" size="small" color="inherit" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </Button>
          )}
        >
          {failure}
        </Alert>
      ) : (
        <Box sx={{ display: 'flex', flexDirection: { xs: 'column', lg: 'row' }, alignItems: { xs: 'stretch', lg: 'flex-start' }, gap: { xs: 1.5, lg: 3 } }}>
          <SetupStepper step={step} done={stepsDone(reads)} subs={stepSubs(reads)} onGo={go} loading={!step} />
          <Card ref={card} variant="outlined" sx={{ flex: 1, minWidth: 0, p: { xs: 2, sm: 3 }, overflow: 'visible' }}>
            {!step && (
              <Box aria-busy="true">
                <Typography variant="caption" component="p" sx={{ m: 0, color: 'text.secondary' }}>Reading your setup…</Typography>
                <Skeleton variant="text" width="60%" sx={{ mt: 1.5 }} />
                <Skeleton variant="text" width="85%" />
                <Skeleton variant="text" width="40%" />
              </Box>
            )}
            {step === 'site' && (
              <SetupSite address={address} onAddress={setAddress} onSave={save} onSkip={skip} saving={saving} error={saveError}
                country={country} onCountry={(c) => setPickedCountry(Number(c))}
                countryReason={!pickedCountry && guessed ? `${W.pickedFromAddress} (${guessed.tld})` : null} />
            )}
            {step === 'tag' && (
              <SetupTag
                tag={tag}
                detect={detect ?? null}
                reading={reading || detectRes === null}
                tab={tab}
                onTab={setTab}
                pageViews={pageViews}
                siteUrl={siteUrl}
                onBack={() => go('site')}
                onSkip={skip}
                onSee={() => go('visit')}
                first={first}
                onCheck={runCheck}
                push={push}
                pushing={pushing}
                onPush={runPush}
                onNavigate={onNavigate}
                ws={ws}
              />
            )}
            {step === 'visit' && (
              <SetupVisit
                pageViews={pageViews}
                live={live}
                check={check}
                checkRefused={checkRefused}
                checkFailed={checkFailed}
                busy={busy}
                hasAddress={Boolean(host)}
                siteUrl={siteUrl}
                first={first}
                wrongKey={wrongKey(detect, tag)}
                onCheck={runCheck}
                onBack={() => go('tag')}
                onHome={home}
                onNavigate={onNavigate}
                ws={ws}
                homeQuiet={aiOpen}
              />
            )}
          </Card>
        </Box>
      )}
      {/* CVL-921 S4: are the site's results (sales, enquiries, sign-ups) arriving? */}
      {!failure && step === 'visit' && <SetupResults ws={ws} sx={{ mt: 2 }} />}
      {/* Slice 6: "Connect your AI" (setup/SetupConnectAi.jsx) — once the tag is live, not while the owner still waits for it. */}
      {!failure && step === 'visit' && tagLive && <SetupConnectAi ws={ws} siteName={name} onOpen={setAiOpen} sx={{ mt: 2 }} />}
      {/* CVL-500 B: the crawl's line from its real state (GET /seo/audit-line), so a reload keeps it; the run-audit
          answer's own words (a refusal's reason) only while no crawl is on file. Under the step since 2026-11-12: over
          it, it pushed the step's one button off a phone's first screen and stood above "Tag is live". */}
      {!failure && (
        <Box sx={{ mt: 2, '&:empty': { display: 'none' } }}>
          <FirstAuditLine ws={ws} place="setup" tick={crawlTick} fallback={crawlNote.fallback} refusal={crawlNote.refusal} />
        </Box>
      )}
      {/* What counts as the site's result, and the panel that sets it (owner ruling Q-S10, 15 Nov). */}
      {!failure && step === 'visit' && <SetupWhatCounts ws={ws} sx={{ mt: 2 }} />}
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

SetupWizard.propTypes = {
  onNavigate: PropTypes.func,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
