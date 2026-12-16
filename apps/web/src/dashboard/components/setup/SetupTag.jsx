import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';
import { orderBecause } from '../../internals/install-logic';
import { hostOf } from '../../internals/setup-visit';
import { SETUP_TABS, pasteWhere, readLead, tabRow, wrongKey } from '../../internals/wizard-logic';
import { SETUP_WAYS as S } from '../../../../../../packages/db/src/owner-words';
import SetupStatusBar, { Spinner } from './SetupStatusBar';
import SetupWays from './SetupWays';

// Step 2 — Add the tag (app audit 2026-09-30, 01-first-day/setup). What we
// read, said once; who will add the tag as one row of tabs in the server's
// order, each way shown in full; and the status bar, which answers "is it
// sending?" by itself. There is no "check it" button: the page views do that.
// The first event moves the wizard on to First visit by itself (SetupWizard).

export default function SetupTag({
  tag, detect, reading, tab, onTab, pageViews, siteUrl, onBack, onSkip, onSee, onCheck, first = null, ws = null, ...ways
}) {
  // The platform the owner picked for "Me"; '' is the one we read (SetupWays.jsx).
  const [platform, setPlatform] = React.useState('');
  const lead = readLead(detect);
  const row = tabRow(detect);
  const current = row.includes(tab) ? tab : row[0];
  // The server's reason names the platform and where the line goes; under "Me" the numbered steps already say both.
  const because = current === 'me' && pasteWhere(detect, platform || null) ? null : orderBecause(detect);
  const shopify = (detect?.report?.stacks ?? []).some((s) => s.id === 'shopify');
  return (
    <>
      <Typography component="h3" variant="subtitle1" tabIndex={-1} sx={{ fontWeight: 600, mb: 1, outline: 'none' }}>Add the tag</Typography>
      {reading ? (
        <Typography variant="body2" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Spinner />
          Reading your site…
        </Typography>
      ) : (
        <Typography variant="body2">
          {lead.text}
          {lead.wrongKey && (
            <>
              {' '}
              <Box component="span" sx={{ color: SEVERITIES.broken.ink }}>{lead.wrongKey}</Box>
              {/* A store with the Shopify app carries the app's own key: nothing to replace (shopify-install.ts, D6). */}
              {shopify && <> {S.shopifyAppTag}</>}
            </>
          )}
        </Typography>
      )}

      <Typography variant="body2" sx={{ fontWeight: 600, mt: 2.5, mb: 0.5 }}>Who will add the tag?</Typography>
      <Tabs
        value={current}
        onChange={(_, next) => onTab(next)}
        aria-label="Who will add the tag"
        // All three stay on screen on a phone: the row wraps (review 2026-11-12: at 390 px the third tab was off the
        // edge behind an arrow — CVL-614 #19). The sliding line cannot follow a wrapped row, so the chosen tab is
        // filled instead, the way every tab looks under the pointer (shared-theme navigation.jsx).
        sx={{
          borderBottom: '1px solid',
          borderColor: 'divider',
          '& .MuiTabs-list': { flexWrap: 'wrap', columnGap: 0.5 },
          '& .MuiTabs-indicator': { display: 'none' },
          '& .MuiTab-root': { minWidth: 48 },
          '& .MuiTab-root.Mui-selected': { bgcolor: 'action.selected', borderColor: 'divider' },
        }}
      >
        {row.map((id) => (
          <Tab key={id} value={id} label={SETUP_TABS[id]} id={`setup-tab-${id}`} aria-controls="setup-tab-panel" />
        ))}
      </Tabs>
      {because && (
        <Typography variant="caption" sx={{ display: 'block', mt: 1.25, color: 'text.secondary' }}>{because}</Typography>
      )}
      <Box role="tabpanel" id="setup-tab-panel" aria-labelledby={`setup-tab-${current}`} sx={{ mt: 2 }}>
        <SetupWays tab={current} tag={tag} detect={detect} platform={platform} onPlatform={setPlatform} {...ways} />
      </Box>

      <Box sx={{ display: 'flex', gap: 1, mt: 3 }}>
        <Button color="inherit" size="small" variant="text" onClick={onBack} sx={{ color: 'text.primary' }}>Back</Button>
        <Button color="inherit" size="small" variant="text" onClick={onSkip} sx={{ color: 'text.secondary' }}>Skip for now</Button>
      </Box>
      <SetupStatusBar
        pageViews={pageViews}
        host={hostOf(siteUrl)}
        siteUrl={siteUrl}
        onSee={onSee}
        onCheck={onCheck}
        first={first}
        wrongKey={wrongKey(detect, tag)}
        snippet={tag?.snippet ?? detect?.snippet ?? null}
        ws={ws}
      />
    </>
  );
}

SetupTag.propTypes = {
  detect: PropTypes.object,
  first: PropTypes.object,
  onBack: PropTypes.func,
  onCheck: PropTypes.func,
  onSee: PropTypes.func,
  onSkip: PropTypes.func,
  onTab: PropTypes.func,
  pageViews: PropTypes.object,
  reading: PropTypes.bool,
  siteUrl: PropTypes.string,
  tab: PropTypes.string,
  tag: PropTypes.object,
  ws: PropTypes.string,
};
