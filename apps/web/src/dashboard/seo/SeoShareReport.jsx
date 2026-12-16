import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { siteCaption } from './labels';
import {
  DEFAULT_EXPIRY, EXPIRY_CHOICES, asksConsent, createBody, linkOrigin, readShares, readTemplates, readWhiteLabel, reportHref,
  shareAction, shareFailureLine, shareUrl, viewsLine,
} from './share-links';
import { sectionsLine } from './report-sections';
import { SHARE_CARD_ID, SHARE_CREATE_ID } from './reports-made';

/**
 * SHARE THIS REPORT (SEO-1 story 30) — under a finished crawl in the Audit
 * tab: open the report page (and print it as the client-ready PDF), and, for
 * the workspace's owner, the share links that open it for somebody with no
 * account.
 *
 * WHAT THE CARD PROMISES IS WHAT THE LINK CARRIES. The sentence below is the
 * contract seo-share-report.mjs keeps and tests/seo-share.test.ts holds it to:
 * this crawl's report and nothing else — no other crawl, nothing about the
 * workspace, no Search Console clicks, impressions or positions. A link works
 * for a month, says the date it stops, and can be revoked from here.
 *
 * THE ONE THING THE OWNER DECIDES. A score re-scored with the site's Search
 * Console clicks (`importance: 'crawl+gsc'`) is partly derived from them, so
 * it goes into a link only with the box below ticked — the explicit include
 * the service records on the link (seo-share.mjs).
 *
 * STORY 31 — THE AGENCY'S LINK. The owner picks how long a link works and may
 * give it a password (sent to the client separately; the room never shows it
 * again). Each link says how often it was opened and when last. Once the
 * agency's own domain is live, the links are shown and copied on it, and the
 * white-label card below (SeoWhiteLabel.jsx) is where the brand and the domain
 * are set.
 *
 * WAVE 3 — A REPORT TEMPLATE. The owner may pick one of the workspace's
 * templates (SeoReportTemplates.jsx): the link carries only its sections, and
 * "Open the report" opens the same sections, so the PDF printed there is the
 * report the link opens. Without one, both are the whole report, as before.
 */

/** The list of live links, and what the owner can do with each. */
export function ShareLinks({ links, origin, onCopy, onRevoke, busy = false, currentRunId = null }) {
  if (links.length === 0) return null;
  return (
    <Stack spacing={1} sx={{ mt: 1.5 }}>
      {links.map((link) => (
        <Stack
          key={link.id}
          direction="row"
          spacing={1}
          sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}
        >
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            <Typography variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
              {shareUrl(origin, link.path)}
            </Typography>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              {link.runId === currentRunId
                ? `Opens this crawl’s report until ${siteCaption(link.expiresAt)}.`
                : `Opens the report of ${link.crawledAt ? `the crawl finished ${siteCaption(link.crawledAt)}` : 'an earlier crawl'}, `
                  + `until ${siteCaption(link.expiresAt)}.`}
              {/* S31: whether it asks for a password, and how often it was opened. */}
              {link.passwordProtected ? ' Asks for a password.' : ''}
              {/* Wave 3: the parts it carries, when a template chose them. */}
              {link.sections ? ` Carries ${sectionsLine(link.sections)}${link.templateName ? ` (${link.templateName})` : ''}.` : ''}
              {` ${viewsLine(link)}`}
            </Typography>
          </Box>
          <Button size="small" onClick={() => onCopy(shareUrl(origin, link.path))}>Copy link</Button>
          <Button size="small" color="error" disabled={busy} onClick={() => onRevoke(link.id)}>Revoke</Button>
        </Stack>
      ))}
    </Stack>
  );
}

ShareLinks.propTypes = {
  links: PropTypes.array.isRequired,
  origin: PropTypes.string.isRequired,
  onCopy: PropTypes.func.isRequired,
  onRevoke: PropTypes.func.isRequired,
  busy: PropTypes.bool,
  /** The crawl on screen, whose links say "this crawl". */
  currentRunId: PropTypes.string,
};

/** The owner's yes to a score weighted by their Search Console clicks. */
export function ScoreConsent({ checked, onChange }) {
  return (
    <FormControlLabel
      sx={{ mt: 1, alignItems: 'flex-start' }}
      control={<Checkbox size="small" checked={checked} onChange={(e) => onChange(e.target.checked)} />}
      label={(
        <Typography variant="body2" sx={{ pt: 0.75 }}>
          Include this crawl’s score. It weighs each page partly by the clicks Search Console reports for it, so it
          is worked out from your Search Console data, though no click or impression count is shown.
        </Typography>
      )}
    />
  );
}

ScoreConsent.propTypes = {
  checked: PropTypes.bool.isRequired,
  onChange: PropTypes.func.isRequired,
};

/** S31: how long the next link works, and its password if it has one. */
export function LinkOptions({ expiresInDays, onExpiry, password, onPassword, busy = false }) {
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mt: 1.5 }}>
      <TextField
        select
        size="small"
        label="Link works for"
        value={expiresInDays}
        disabled={busy}
        onChange={(event) => onExpiry(Number(event.target.value))}
        sx={{ minWidth: 160 }}
      >
        {EXPIRY_CHOICES.map((days) => <MenuItem key={days} value={days}>{`${days} days`}</MenuItem>)}
      </TextField>
      <TextField
        size="small"
        type="password"
        label="Password (optional)"
        autoComplete="new-password"
        value={password}
        disabled={busy}
        onChange={(event) => onPassword(event.target.value)}
        helperText="At least 8 characters. Send it to your client separately: it is not shown again."
        sx={{ flexGrow: 1 }}
      />
    </Stack>
  );
}

/** Wave 3: which of the workspace's report templates the next link uses. */
export function TemplatePick({ templates, value, onChange, busy = false }) {
  if (templates.length === 0) return null;
  return (
    <TextField
      select
      size="small"
      label="Report template"
      value={value}
      disabled={busy}
      onChange={(event) => onChange(event.target.value)}
      sx={{ mt: 1.5, minWidth: 240 }}
    >
      <MenuItem value="">The whole report</MenuItem>
      {templates.map((t) => <MenuItem key={t.id} value={t.id}>{`${t.name} · ${sectionsLine(t.sections)}`}</MenuItem>)}
    </TextField>
  );
}

TemplatePick.propTypes = {
  templates: PropTypes.array.isRequired,
  value: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  busy: PropTypes.bool,
};

LinkOptions.propTypes = {
  expiresInDays: PropTypes.number.isRequired,
  onExpiry: PropTypes.func.isRequired,
  password: PropTypes.string.isRequired,
  onPassword: PropTypes.func.isRequired,
  busy: PropTypes.bool,
};

/**
 * The card as it reads for one state of the service's answers. With no
 * finished crawl on screen (one is running, failed, or is a list crawl) it is
 * only the live links, so a link to an earlier crawl stays revocable; with
 * none of those either, it is nothing.
 */
export function ShareCardView({
  ws, runId, shares, asked, includeScore, onInclude, busy, line, origin, onCreate, onCopy, onRevoke,
  expiresInDays = DEFAULT_EXPIRY, onExpiry = () => {}, password = '', onPassword = () => {},
  templates = [], templateId = '', onTemplate = () => {}, listLinks = true,
}) {
  const picked = templates.find((t) => t.id === templateId) ?? null;
  if (!runId && (!listLinks || shares.shares.length === 0)) return null;
  return (
    <Card variant="outlined" id={SHARE_CARD_ID}>
      <CardContent>
        <Typography variant="subtitle1">Share this report</Typography>
        {runId ? (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
            A read-only page with this crawl’s score, the problems below with how to fix each one, and the checks it
            could not run, for someone without an account. It carries this crawl and nothing else: no other crawl,
            nothing else from this workspace, and no Search Console clicks, impressions or positions. Save it as a PDF
            from the same page.
          </Typography>
        ) : null}
        {runId && shares.state === 'owner' ? (
          <TemplatePick templates={templates} value={templateId} onChange={onTemplate} busy={busy} />
        ) : null}
        {runId && asked && shares.state === 'owner' ? <ScoreConsent checked={includeScore} onChange={onInclude} /> : null}
        {runId && shares.state === 'owner' ? (
          <LinkOptions expiresInDays={expiresInDays} onExpiry={onExpiry} password={password} onPassword={onPassword} busy={busy} />
        ) : null}
        {runId ? (
          <Stack direction="row" spacing={1} sx={{ mt: 1.5, flexWrap: 'wrap', rowGap: 1 }}>
            <Button variant="outlined" href={reportHref(import.meta.env.BASE_URL, ws, picked?.sections)} target="_blank" rel="noopener">
              Open the report
            </Button>
            {shares.state === 'owner' ? (
              <Button id={SHARE_CREATE_ID} variant="contained" disabled={busy || (asked && !includeScore)} onClick={onCreate}>
                Create a share link
              </Button>
            ) : null}
          </Stack>
        ) : null}
        {shares.state === 'not-owner' ? (
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
            Only the owner of this workspace can create share links. You can still open the report and save it as a
            PDF.
          </Typography>
        ) : null}
        {shares.state === 'error' && listLinks ? (
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
            The share links for this workspace could not be read just now, so none are listed.
          </Typography>
        ) : null}
        <ShareLinks
          links={listLinks ? shares.shares : []}
          origin={origin}
          busy={busy}
          currentRunId={runId}
          onCopy={onCopy}
          onRevoke={onRevoke}
        />
        {line ? <Alert severity={line.severity} sx={{ mt: 1.5 }}>{line.text}</Alert> : null}
      </CardContent>
    </Card>
  );
}

ShareCardView.propTypes = {
  ws: PropTypes.string.isRequired,
  runId: PropTypes.string,
  /** readShares()'s answer: { state, shares }. */
  shares: PropTypes.object.isRequired,
  /** Whether the owner's yes to a click-weighted score is asked for. */
  asked: PropTypes.bool,
  includeScore: PropTypes.bool,
  onInclude: PropTypes.func,
  busy: PropTypes.bool,
  line: PropTypes.object,
  origin: PropTypes.string.isRequired,
  onCreate: PropTypes.func,
  onCopy: PropTypes.func.isRequired,
  onRevoke: PropTypes.func.isRequired,
  expiresInDays: PropTypes.number,
  onExpiry: PropTypes.func,
  password: PropTypes.string,
  onPassword: PropTypes.func,
  /** Wave 3: the workspace's report templates, the one picked ('' = the whole report). */
  templates: PropTypes.array,
  templateId: PropTypes.string,
  onTemplate: PropTypes.func,
  /** Wave 5 (C): false where "Reports made" lists every link instead. */
  listLinks: PropTypes.bool,
};

/**
 * The card's state. The room mounts it keyed by the crawl on screen, so a yes
 * ticked for one crawl's click-weighted score, a refusal and a status line all
 * start over with the next crawl (SeoAuditSection.jsx).
 */
export default function SeoShareReport({ ws, runId = null, clickWeighted = false, listLinks = true, onChange = () => {} }) {
  const [shares, setShares] = React.useState({ state: 'loading', shares: [] });
  const [busy, setBusy] = React.useState(false);
  const [line, setLine] = React.useState(null);
  const [includeScore, setIncludeScore] = React.useState(false);
  // The service's last refusal of a create: it can say the score needs the
  // owner's yes before the room's own read knows the score was re-weighted.
  const [refusal, setRefusal] = React.useState(null);
  // S31: the next link's expiry and password, and the white-label settings
  // (whose live domain is where the links are shown and copied).
  const [expiresInDays, setExpiresInDays] = React.useState(DEFAULT_EXPIRY);
  const [password, setPassword] = React.useState('');
  const [whiteLabel, setWhiteLabel] = React.useState({ state: 'loading', settings: null });
  // Wave 3: the report templates, and the one the next link uses ('' = the whole report).
  const [templates, setTemplates] = React.useState([]);
  const [templateId, setTemplateId] = React.useState('');
  const appOrigin = typeof window === 'undefined' ? '' : window.location.origin;
  const origin = linkOrigin(appOrigin, whiteLabel.settings?.domain);
  // The owner's yes is asked only when the score travels (seo-share.mjs).
  const picked = templates.find((t) => t.id === templateId) ?? null;
  const asked = asksConsent(clickWeighted && (!picked || picked.sections.includes('score')), refusal);

  const reload = React.useCallback(async () => setShares(await readShares(ws)), [ws]);
  React.useEffect(() => {
    reload();
  }, [reload]);
  React.useEffect(() => {
    let cancelled = false;
    readTemplates(ws).then((next) => {
      if (!cancelled) setTemplates(next.templates);
    });
    readWhiteLabel(ws).then((next) => {
      if (!cancelled) setWhiteLabel(next);
    });
    return () => {
      cancelled = true;
    };
  }, [ws]);

  const act = async (body, done) => {
    setBusy(true);
    setLine(null);
    const { status, body: answer } = await shareAction(ws, body);
    setBusy(false);
    if (status < 200 || status >= 300) {
      if (body.action === 'create') setRefusal(answer);
      setLine({ severity: 'warning', text: shareFailureLine(status, answer) });
      return;
    }
    setLine({ severity: 'success', text: done });
    // A password is for one link: the next one starts without it.
    if (body.action === 'create') setPassword('');
    reload();
    onChange();
  };
  const copy = async (url) => {
    try {
      await navigator.clipboard.writeText(url);
      setLine({ severity: 'success', text: 'Copied.' });
    } catch {
      setLine({ severity: 'info', text: 'Copy the address from the line above.' });
    }
  };

  return (
    <>
      <ShareCardView
        ws={ws}
        runId={runId}
        shares={shares}
        asked={asked}
        includeScore={includeScore}
        onInclude={setIncludeScore}
        busy={busy}
        line={line}
        origin={origin}
        expiresInDays={expiresInDays}
        onExpiry={setExpiresInDays}
        password={password}
        onPassword={setPassword}
        templates={templates}
        templateId={templateId}
        onTemplate={(id) => { setTemplateId(id); setRefusal(null); }}
        listLinks={listLinks}
        onCreate={() => act(
          createBody(runId, asked, includeScore, { expiresInDays, password, templateId: templateId || null }),
          password === ''
            ? 'Link created. Anyone with it can open this crawl’s report.'
            : 'Link created. It opens this crawl’s report with the password you set.',
        )}
        onCopy={copy}
        onRevoke={(id) => act({ action: 'revoke', id }, 'Revoked. That link opens nothing now.')}
      />
      {/* The white-label card is not mounted here (owner, 2026-10-06): white-label is
          an opt-in module, off by default (tabs.js WHITE_LABEL_MODULE). The links
          still open on the agency's domain when one is live (`origin` above). */}
    </>
  );
}

SeoShareReport.propTypes = {
  ws: PropTypes.string.isRequired,
  /** The finished native crawl on screen (seo_audit_runs.id), or null when
   *  there is none: the card then lists the live links and nothing else. */
  runId: PropTypes.string,
  /** Its score was re-scored with Search Console clicks (`importance: 'crawl+gsc'`). */
  clickWeighted: PropTypes.bool,
  /** Wave 5 (C): list the live links here (true), or leave them to "Reports made". */
  listLinks: PropTypes.bool,
  /** Called after a link is made or revoked here. */
  onChange: PropTypes.func,
};
