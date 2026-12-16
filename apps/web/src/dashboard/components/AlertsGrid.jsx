import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import MailOutlineRoundedIcon from '@mui/icons-material/MailOutlineRounded';
import Copyright from '../internals/components/Copyright';
import { useLiveJson } from '../internals/useLiveJson';
import { useSiteType } from '../internals/useSiteType';
import { connectCall } from '../internals/connect-call';
import { refusalSentence } from '../internals/alert-controls';
import { optimistic, refusalLine } from '../internals/undoToasts';
import { alertSections, funnelLimit } from '../internals/alert-catalogue';
import { checksByRule, digestsByDay, liveModel } from '../internals/alert-history';
import { deliveryParts, statusSentence, workspaceLastEmail } from '../internals/alert-status';
import AlertOnSection from './alerts/AlertOnSection';
import AlertSuggestions from './alerts/AlertSuggestions';
import AlertCatalogue from './alerts/AlertCatalogue';
import { ROOMS } from '../../../../../packages/db/src/owner-words';
import { utcDaySpan } from '../internals/reportZone';

/**
 * Alerts — what is watched, whether each daily check ran, and whether the email
 * reached anyone (app audit 2026-09-30, 06-follow-up/alerts).
 *
 * STATUS FIRST. One sentence under the title says whether anything is wrong
 * and what is covered; then "On" (each rule with its 14 days), then the
 * suggestions with a switch as the main control, then everything else we can
 * watch, folded. Creating an alert is switching its row on — there is no form.
 *
 * READ-AFTER-WRITE GOES THROUGH THE WRITE SERVICE. The page's normal read is
 * `/alerts` off the stats service, which caches for 30 seconds — correct there,
 * and wrong in the second after somebody presses a switch and looks straight
 * back at it. Every write here returns the full rule list, and the page renders
 * that instead of waiting for the cache to turn over.
 *
 * Every sentence about a check comes from packages/db/src/alert-copy — the
 * module the briefing renders from — so the page and the inbox can never
 * describe one check differently.
 */

function AlertsSkeleton() {
  return (
    <Card role="status" variant="outlined" aria-busy="true" aria-label="Loading your alerts" sx={{ p: 0, mb: 3 }}>
      {[0, 1, 2, 3].map((i) => (
        <Box key={i} data-skeleton-row sx={{ p: 2, display: 'grid', gridTemplateColumns: { xs: '44px 1fr', md: '44px 1fr 260px' }, gap: 2, borderTop: i ? '1px solid' : 0, borderColor: 'divider' }}>
          <Skeleton variant="rounded" width={34} height={18} />
          <Box>
            <Skeleton variant="text" width="46%" />
            <Skeleton variant="text" width="72%" />
          </Box>
          <Box sx={{ display: { xs: 'none', md: 'flex' }, gap: '3px' }}>
            {Array.from({ length: 14 }, (_, k) => <Skeleton key={k} variant="rounded" width={14} height={14} />)}
          </Box>
        </Box>
      ))}
    </Card>
  );
}

// `embedded` (CVL-388 S9-3): drawn inside Settings › Alerts, so no page footer of its own.
export default function AlertsGrid({ ws, wsName, workspaces, embedded = false, onReady = null }) {
  const { data, error, retry } = useLiveJson(`/alerts?ws=${ws}`);
  // Drawn in Settings, it says when its answer is in (Settings scrolls to it again then: QA-062).
  const answered = Boolean(data || error);
  React.useEffect(() => { if (answered) onReady?.(); }, [answered]); // eslint-disable-line react-hooks/exhaustive-deps
  // Set by every write, from the rule list the write itself returns — so the
  // page never shows a stale switch while the 30s read cache turns over.
  const [written, setWritten] = React.useState(null);
  const [busy, setBusy] = React.useState(null);
  const [refused, setRefused] = React.useState({});
  const [drafts, setDrafts] = React.useState({});
  const [flashId, setFlashId] = React.useState(null);
  const now = new Date().toISOString();
  const siteName = wsName || 'this site';
  const sessions = (workspaces ?? []).find((w) => w.id === ws)?.sessions;

  React.useEffect(() => {
    setWritten(null);
    setRefused({});
    setDrafts({});
  }, [ws]);

  // A rule just switched on moves to On and is scrolled into view.
  React.useEffect(() => {
    if (!flashId) return undefined;
    document.querySelector(`[data-rule="${flashId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const t = setTimeout(() => setFlashId(null), 2400);
    return () => clearTimeout(t);
  }, [flashId]);

  // One write, whatever it is. Returns whether it saved, so a row can decide
  // whether to close its editor — a refused draft must not be thrown away.
  const post = React.useCallback(
    async (key, body, opts = {}) => {
      setBusy(key);
      setRefused((r) => ({ ...r, [key]: undefined }));
      const res = await connectCall('/connect/alerts', { method: 'POST', body: { ws, ...body } });
      setBusy(null);
      if (res.status === 200 && Array.isArray(res.body?.rules)) {
        setWritten(res.body.rules);
        const id = opts.flashId ?? (opts.flashAdded ? res.body.alert_id : null);
        if (id) setFlashId(id);
        return true;
      }
      setRefused((r) => ({ ...r, [key]: refusalSentence(res) }));
      return false;
    },
    [ws],
  );

  // L8: switch off, snooze and wake change the row at once and send at once; a refusal puts the row
  // back and says why, a success offers Undo (the reverse write). The answer's own rule list then
  // replaces the guess, as with every other write here.
  const rulesNow = written ?? data?.rules;
  const edit = React.useCallback((rule, change, back) => {
    const step = ({ patch, body, message, what }, undo) => {
      let before;
      return {
        apply: () => setWritten((w) => {
          before = w;
          return (w ?? rulesNow ?? []).map((r) => (r.id === rule.id ? { ...r, ...patch } : r));
        }),
        revert: () => setWritten(before),
        send: async () => {
          const res = await connectCall('/connect/alerts', { method: 'POST', body: { ws, alert_id: rule.id, ...body }, keepalive: true });
          if (res.status === 200 && Array.isArray(res.body?.rules)) setWritten(res.body.rules);
          return res;
        },
        ok: (res) => res.status === 200 && Array.isArray(res.body?.rules),
        // The room's own sentence when it has one; never "did not save" twice under "Not saved".
        refusal: (res) => (res.status === 0 || res.status === 403 || res.body?.reason ? refusalSentence(res) : refusalLine(res)),
        message,
        what,
        undo,
      };
    };
    return optimistic(step(change, step(back)));
  }, [ws, rulesNow]);

  const siteType = useSiteType(ws); // CVL-572 place 3: the result step is named by the site's type
  const ctl = React.useMemo(() => ({
    ws,
    siteType,
    busy,
    refused,
    drafts,
    post,
    edit,
    setDraft: (key, value) => setDrafts((d) => ({ ...d, [key]: value })),
    clearDraft: (key) => setDrafts((d) => { const n = { ...d }; delete n[key]; return n; }),
  }), [ws, siteType, busy, refused, drafts, post, edit]);

  const rules = written ?? data?.rules ?? [];
  const sections = alertSections(rules);
  const byRule = React.useMemo(() => checksByRule(data?.checks), [data]);
  const days = React.useMemo(() => digestsByDay(data?.days), [data]);
  // The models change with the rules, the read and the hour — not on every
  // [removed when published: a note that named a real site or a private business detail]
  const clock = `${now.slice(0, 13)}:00:00.000Z`;
  const live = React.useMemo(
    () => alertSections(rules).on.map((rule) => ({ rule, model: liveModel(rule, byRule.get(rule.id) ?? [], days, clock) })),
    [rules, byRule, days, clock],
  );
  const delivery = deliveryParts(siteName, workspaceLastEmail(data?.checks));
  const nothingElse = sections.on.length === 0 && sections.suggested.length === 0;

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6" sx={{ overflowWrap: 'anywhere' }}>
        {ROOMS.alerts.heading} — {siteName}
      </Typography>
      {data && !error && (
        <Typography variant="body1" sx={{ fontWeight: 600, mt: 0.5 }}>
          {statusSentence({ live, suggested: sections.suggested.length, siteName, sessions })}
        </Typography>
      )}

      <Box sx={{ maxWidth: 900, mt: 1.5, mb: 3, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          We check these once a day, over one full day ({utcDaySpan()}), and put what we find in your daily briefing email. You hear when something starts and again when it stops.
        </Typography>
        {data && !error && (
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0, display: 'flex', gap: 0.75, alignItems: 'flex-start' }}>
            <MailOutlineRoundedIcon aria-hidden sx={{ fontSize: 16, mt: '1px' }} />
            <span>
              {delivery.before}
              <Link href={`#/digests?ws=${encodeURIComponent(ws ?? '')}`} variant="caption">
                {delivery.link}
              </Link>
              {delivery.after}
              {delivery.tail && <> <span>{delivery.tail}</span></>}
            </span>
          </Typography>
        )}
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0, pl: { md: 2.75 } }}>
          Slack, Telegram and your own address get new to-dos instead. Set them up in{' '}
          <Link href={`#/destinations?ws=${encodeURIComponent(ws ?? '')}`} variant="caption">
            {ROOMS.destinations.menu}
          </Link>
          .
        </Typography>
      </Box>

      {error && (
        <Card variant="outlined" role="alert" sx={{ p: 2, mb: 3 }}>
          <Typography variant="body2">
            We could not load your alerts just now, so we cannot show which are on. Nothing you did caused this.
          </Typography>
          <Button size="small" variant="outlined" onClick={retry} sx={{ mt: 1.5 }}>
            Try again
          </Button>
        </Card>
      )}
      {!data && !error && <AlertsSkeleton />}

      {data && !error && (
        <>
          <AlertOnSection live={live} byRule={byRule} now={now} ctl={ctl} flashId={flashId} />
          <AlertSuggestions rules={sections.suggested} siteName={siteName} ctl={ctl} />
          {/* SEO change alerts (S27, its own lane) list here once that slice ships; not built twice. */}
          <AlertCatalogue items={sections.rest} nothingElse={nothingElse} ctl={ctl} funnelLimit={funnelLimit({ rules, sessions })} />
        </>
      )}

      {embedded ? null : <Copyright sx={{ my: 4 }} />}
    </Box>
  );
}

AlertsGrid.propTypes = {
  embedded: PropTypes.bool,
  onReady: PropTypes.func,
  workspaces: PropTypes.array,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
