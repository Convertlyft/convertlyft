import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControl from '@mui/material/FormControl';
import FormLabel from '@mui/material/FormLabel';
import Link from '@mui/material/Link';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import { PLUGINS, SETUP_WAYS as S, SHOPIFY_APP, WORDPRESS_PLUGIN_LISTING } from '../../../../../../packages/db/src/owner-words';
import { SEVERITIES } from '../../internals/severity';
import { INSTALL_WAYS, shopifyPastes } from '../../internals/install-logic';
import { CONNECT_FIRST, NOT_NEEDED, TO_ACCOUNTS, pullRequestTile } from '../../internals/install-ways';
import { developerMailto, developerMessage, pasteWhere } from '../../internals/wizard-logic';
import { CodeBlock, CopyButton } from '../install/InstallCode';
import { ShopifyPasteSteps, StepNumber } from '../install/InstallLine';

// One way at a time under the "Who will add the tag?" tabs, each in full
// (app audit 2026-09-30, 01-first-day/setup). The words of the three ways are
// the Install room's (INSTALL_WAYS); the copy pieces, the Shopify pastes and the
// pull-request rule are Install's own components and functions, not copies.
//
// "ME" HAS ONE MAIN ACTION PER PLATFORM (owner, 2026-11-12: "look at the flow
// for each one"). A Shopify store: the app. A WordPress site: the plugin and
// its site key. Every other platform we know: numbered steps with its own menu
// path. A site we could not recognise gets the line, then is asked what it is
// built with: the answer turns the panel into that platform's steps.
// The slower fallback of each is one press away, folded, never in the way.
// A long text to send (the developer's message, the AI tool's paragraph) sits
// UNDER its buttons: at 390 px they were two screens down (review 2026-11-12).

const fill = (text, vars) => Object.entries(vars).reduce((t, [k, v]) => t.replace(`{${k}}`, v), text);

function Title({ title, what = null }) {
  return (
    <>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>{title}</Typography>
      {what && <Typography variant="body2" sx={{ mt: 0.25, color: 'text.secondary' }}>{what}</Typography>}
    </>
  );
}

Title.propTypes = { title: PropTypes.string, what: PropTypes.string };

/** Prose, shown in full and wrapping between words; only the line inside it may break anywhere. */
function Prose({ text, snippet }) {
  const parts = snippet && text.includes(snippet) ? text.split(snippet) : [text];
  return (
    <Box
      data-verbatim=""
      sx={{ mt: 1.5, p: 1.5, borderRadius: 1, bgcolor: 'action.hover', fontSize: 13.5, lineHeight: 1.55, whiteSpace: 'pre-wrap', overflowWrap: 'break-word', color: 'text.primary' }}
    >
      {parts.map((part, i) => (
        <span key={i}>
          {part}
          {i < parts.length - 1 && (
            <Box component="span" sx={(t) => ({ fontFamily: t.typography.fontFamilyMono, fontSize: 12, overflowWrap: 'anywhere' })}>
              {snippet}
            </Box>
          )}
        </span>
      ))}
    </Box>
  );
}

Prose.propTypes = { snippet: PropTypes.string, text: PropTypes.string };

const ACTS = { display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.5, '& > .MuiButton-root': { width: { xs: '100%', sm: 'auto' } } };

/** The steps of one way, numbered: a sentence each and, where it has one, the thing to press. */
function StepList({ steps }) {
  return (
    <Box component="ol" sx={{ listStyle: 'none', m: 0, mt: 2, p: 0, display: 'grid', gap: 2 }}>
      {steps.map((step, i) => (
        <Box component="li" key={step.text} sx={{ display: 'flex', gap: 1.25, alignItems: 'flex-start' }}>
          <StepNumber n={i + 1} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="body2">{step.text}</Typography>
            {step.control ?? null}
          </Box>
        </Box>
      ))}
    </Box>
  );
}

StepList.propTypes = { steps: PropTypes.array };

/** The slower way, one press away (a native fold, as Connect your AI's). */
function Fold({ summary, children }) {
  return (
    <Box component="details" sx={{ mt: 2.5 }}>
      <Typography component="summary" variant="body2" sx={{ cursor: 'pointer', fontWeight: 600, py: { xs: 1.25, sm: 0.5 } }}>
        {summary}
      </Typography>
      <Box sx={{ pb: 0.5 }}>{children}</Box>
    </Box>
  );
}

Fold.propTypes = { children: PropTypes.node, summary: PropTypes.string };

/**
 * What the site is built with. `known` (we read it, or the owner picked it): a quiet "A different platform?" under
 * the steps. Not known: asked by name, under the line, with what picking changes (PageFlows A2).
 */
function PlatformPick({ detect, platform, onPlatform, known }) {
  const platforms = detect?.platforms ?? [];
  if (!platforms.length) return null;
  return (
    // The label above its field, as every field in setup (SetupSite): a floating label shrinks to 9px here.
    <FormControl sx={{ mt: 3, width: { xs: '100%', sm: 300 } }}>
      <FormLabel htmlFor="setup-platform">{known ? 'A different platform?' : S.builtWith}</FormLabel>
      <TextField
        id="setup-platform"
        select
        size="small"
        fullWidth
        helperText={known ? undefined : S.builtWithHelp}
        value={platform ?? ''}
        onChange={(e) => onPlatform?.(e.target.value)}
        // A real <select>: the phone's own picker. (The old SelectProps / InputLabelProps are not props of this MUI
        // version, so the list was never native.)
        slotProps={{ select: { native: true }, formHelperText: { sx: { mx: 0, mt: 0.75, fontSize: 12, lineHeight: 1.5, color: 'text.secondary' } } }}
        sx={{ '& .MuiInputBase-root': { minHeight: { xs: 44, sm: 0 } } }}
      >
        <option value="">Pick yours</option>
        {platforms.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </TextField>
    </FormControl>
  );
}

PlatformPick.propTypes = { detect: PropTypes.object, known: PropTypes.bool, onPlatform: PropTypes.func, platform: PropTypes.string };

function PullRequest({ tag, detect, push, pushing, onPush, onNavigate }) {
  const state = pullRequestTile(tag, detect);
  const toConnections = (
    <Button size="small" variant="text" onClick={() => onNavigate?.('channels')} sx={{ color: 'text.primary' }}>
      {TO_ACCOUNTS}
    </Button>
  );
  if (state === 'not_needed') return <Typography variant="body2" sx={{ mt: 1.5, color: 'text.secondary' }}>{NOT_NEEDED}</Typography>;
  if (state === 'connect') {
    return (
      <>
        <Typography variant="body2" sx={{ mt: 1.5, color: 'text.secondary' }}>{CONNECT_FIRST}</Typography>
        <Box sx={ACTS}>{toConnections}</Box>
      </>
    );
  }
  return (
    <>
      <Box sx={ACTS}>
        <Button size="small" variant="outlined" disabled={pushing} onClick={onPush}>
          {pushing ? 'Opening…' : 'Open a draft pull request'}
        </Button>
      </Box>
      {push && (
        <Typography variant="body2" sx={{ mt: 1, color: push.severity ? SEVERITIES[push.severity].ink : 'text.primary' }}>
          {push.text}{' '}
          {push.url && <Link href={push.url} target="_blank" rel="noreferrer">See it on GitHub</Link>}
        </Typography>
      )}
      {push?.connections && <Box sx={ACTS}>{toConnections}</Box>}
    </>
  );
}

PullRequest.propTypes = {
  detect: PropTypes.object, onNavigate: PropTypes.func, onPush: PropTypes.func, push: PropTypes.object, pushing: PropTypes.bool, tag: PropTypes.object,
};

/** "Me": the one main action for the platform the owner picked, else the one we read, else the line and the question. */
function Me({ tag, detect, platform, onPlatform }) {
  const snippet = tag?.snippet ?? detect?.snippet ?? null;
  const where = pasteWhere(detect, platform || null);
  const pastes = shopifyPastes(tag, detect, platform || null);
  const pick = (known) => <PlatformPick detect={detect} platform={platform} onPlatform={onPlatform} known={known} />;
  // Tag Manager beside another platform (owner, 2026-11-13): a second way, one press away. Not on a Shopify store:
  // a container does not run on Shopify's checkout, and the app is what counts the sale.
  const has = (list) => (list ?? []).some((x) => x.id === 'gtm');
  const viaGtm = where && where.id !== 'gtm' && has(detect?.report?.stacks) && has(detect?.platforms) && (
    <Typography variant="body2" sx={{ mt: 2.5, color: 'text.secondary' }}>
      {S.gtmToo}{' '}
      <Link component="button" type="button" variant="body2" onClick={() => onPlatform?.('gtm')} sx={{ py: { xs: 1.25, sm: 0.5 }, verticalAlign: 'baseline' }}>
        {S.viaGtm}
      </Link>
    </Typography>
  );
  if (pastes) {
    return (
      <>
        {/* The listed app first (owner, 2026-11-03); the two pastes are the fallback, folded. */}
        <Title title={SHOPIFY_APP.cardTitle} what={pastes.app.how} />
        <Box sx={ACTS}>
          <Button size="small" variant="contained" href={pastes.app.href} target="_blank" rel="noopener noreferrer" endIcon={<OpenInNewRoundedIcon />}>
            {pastes.app.title}
          </Button>
        </Box>
        {/* The limit, in the same breath (voice.md): one shop is one workspace of its own (ruling D6, shopify-install.ts). */}
        <Typography variant="body2" sx={{ mt: 1.5, color: 'text.secondary' }}>{S.shopifyOneWorkspace}</Typography>
        <Fold summary={pastes.orPaste}>
          <ShopifyPasteSteps pastes={pastes} owner={tag?.workspace_name ?? 'this site'} variant="outlined" />
        </Fold>
        {pick(true)}
      </>
    );
  }
  if (where?.id === 'wordpress' && tag?.public_key) {
    // WordPress Connect (owner, 2026-11-13): the site read's link opens the plugin settings on their site with the key
    // filled in (snippet.ts wordpressConnectUrl). An older plugin ignores the link, so copying the key stays, folded.
    const open = detect?.wordpress_connect_url;
    const install = {
      text: S.wpInstall,
      control: (
        <Link href={WORDPRESS_PLUGIN_LISTING} target="_blank" rel="noopener noreferrer" variant="body2" sx={{ display: 'inline-block', py: { xs: 1.25, sm: 0.5 } }}>
          {PLUGINS.wpCta}
        </Link>
      ),
    };
    const byHand = [
      { text: S.wpCopy, control: <Box sx={{ ...ACTS, mt: 1 }}><CopyButton text={tag.public_key} label={S.wpKey} variant={open ? 'outlined' : 'contained'} /></Box> },
      { text: S.wpPaste },
    ];
    const connect = [
      {
        text: S.wpOpen,
        control: (
          <Box sx={{ ...ACTS, mt: 1 }}>
            <Button size="small" variant="contained" href={open} target="_blank" rel="noopener noreferrer" endIcon={<OpenInNewRoundedIcon />}>{S.wpOpenCta}</Button>
          </Box>
        ),
      },
      { text: S.wpSave },
    ];
    return (
      <>
        <Title title={S.wpTitle} what={S.wpWhat} />
        <StepList steps={[install, ...(open ? connect : byHand)]} />
        {open && <Fold summary={S.wpOrKey}><StepList steps={byHand} /></Fold>}
        <Fold summary={S.orPasteLine}>
          <CodeBlock text={snippet} label="Copy the line" pending={!snippet} />
          <Typography variant="body2" sx={{ mt: 1.5 }}>{fill(S.pasteHere, { platform: where.name, placement: where.placement })}</Typography>
        </Fold>
        {viaGtm}
        {pick(true)}
      </>
    );
  }
  if (where) {
    // Tag Manager drops a pasted script's data- attributes, so it gets the server's own version (snippet.ts gtmSnippet).
    const gtm = where.id === 'gtm';
    const line = gtm ? (tag?.gtm_snippet ?? detect?.gtm_snippet ?? null) : snippet;
    return (
      <>
        <Title title={fill(S.pasteOn, { platform: where.name })} />
        <StepList
          steps={[
            { text: gtm ? S.copyGtm : S.copyLine, control: <CodeBlock text={line} variant="contained" label="Copy the line" pending={!line} /> },
            { text: fill(S.pasteHere, { platform: where.name, placement: where.placement }) },
            { text: gtm ? S.gtmPublish : S.publish },
          ]}
        />
        {viaGtm}
        {pick(true)}
      </>
    );
  }
  return (
    <>
      <Title {...INSTALL_WAYS.paste} />
      <CodeBlock text={snippet} variant="contained" label="Copy the line" pending={!snippet} />
      {pick(false)}
    </>
  );
}

Me.propTypes = { detect: PropTypes.object, onPlatform: PropTypes.func, platform: PropTypes.string, tag: PropTypes.object };

export default function SetupWays({ tab, tag, detect, platform = '', onPlatform = null, ...pr }) {
  const snippet = tag?.snippet ?? detect?.snippet ?? null;
  if (tab === 'developer') {
    const message = developerMessage({ snippet, siteUrl: tag?.site_url ?? null, detect, pixel: tag?.shopify_pixel });
    // The message says a Shopify store's purchase script comes separately: it is here, beside the message.
    const script = shopifyPastes(tag, detect)?.steps.find((s) => s.id === 'pixel');
    return (
      <>
        <Title
          title="Send this to your developer"
          what="It has the line, where it goes, and nothing else. We do not send it for you — it goes from your own email, to whoever you choose."
        />
        <Box sx={ACTS}>
          <Button size="small" variant="contained" disabled={!message} href={message ? developerMailto(message) : undefined}>
            Open it in my email
          </Button>
          <CopyButton text={message} label="Copy the message" />
        </Box>
        {message && <Prose text={message} snippet={snippet} />}
        {script && (
          <Box sx={{ mt: 3 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{script.title}</Typography>
            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>{script.where}</Typography>
            <CodeBlock text={script.text} wideLabel="Copy the script" collapsible />
          </Box>
        )}
      </>
    );
  }
  if (tab === 'ai') {
    const prompt = detect?.ai_builder_prompt ?? tag?.ai_builder_prompt ?? null;
    return (
      <>
        <Title {...INSTALL_WAYS['ai-builder']} />
        <Box sx={ACTS}>
          <CopyButton text={prompt} label="Copy the paragraph" variant="contained" />
        </Box>
        {prompt && <Prose text={prompt} snippet={snippet} />}
      </>
    );
  }
  if (tab === 'pr') {
    return (
      <>
        <Title {...INSTALL_WAYS['pull-request']} />
        <PullRequest tag={tag} detect={detect} {...pr} />
      </>
    );
  }
  return <Me tag={tag} detect={detect} platform={platform} onPlatform={onPlatform} />;
}

SetupWays.propTypes = {
  detect: PropTypes.object,
  onNavigate: PropTypes.func,
  onPlatform: PropTypes.func,
  onPush: PropTypes.func,
  platform: PropTypes.string,
  push: PropTypes.object,
  pushing: PropTypes.bool,
  tab: PropTypes.string,
  tag: PropTypes.object,
};
