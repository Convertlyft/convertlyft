import * as React from 'react';
import PropTypes from 'prop-types';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { Notice, WithStrong } from './GateFrame';

// WHAT THE CONFIRMATION LINK CONFIRMS, SAID BEFORE THE PRESS (CVL-612 P-01/P-02, the #1758 Tier-2 scan).
//
// Someone can be sent another person's pending link (they would be signed in to that account), and a sign-up made
// with an invite seats whoever opens its link in the inviter's workspace. So "Choose your password" says which
// address it confirms and, when an invite rides the link, where it seats them and who invited, with the choice to
// make their own workspace instead. Read from the server without spending the link.
//
// Its own chunk (ChoosePassword loads it lazily): the gate is in the signed-out first download and the signed-in
// set, and both budgets only go down (scripts/ci/bundle-budget.mjs). A plain checkbox, not MUI's: Checkbox and
// FormControlLabel share SwitchBase and mergeSlotProps with the signed-in chunks, which rollup then splits out into
// new chunks a signed-in load fetches (+1,024 B, review of #1881 round 2).

/** The owner's words (copy table, CVL-612). */
export const LINK_WORDS = {
  confirms: (email) => `This link confirms ${email}.`,
  joining: (site, inviter) => (inviter ? `You’re joining ${site} from ${inviter}.` : `You’re joining ${site}.`),
  ownWorkspace: 'Make my own workspace instead',
};

/**
 * The link's facts, read without spending it (POST /api/auth/verify { token, peek: true }). A 400 is a dead link (the
 * press's one refusal for every kind); no answer says nothing, and the page keeps its general words.
 * @returns {Promise<{ ok: true, email: string, joining: { site: string, inviter: string | null } | null } | { ok: false, deadLink: boolean }>}
 */
export async function peekEmailLink(token, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl('/api/auth/verify', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, peek: true }),
    });
  } catch {
    return { ok: false, deadLink: false };
  }
  const body = await res.json().catch(() => null);
  if (res.status === 200 && typeof body?.email === 'string') {
    const j = body.joining;
    const joining = j && typeof j.site === 'string' ? { site: j.site, inviter: typeof j.inviter === 'string' ? j.inviter : null } : null;
    return { ok: true, email: body.email, joining };
  }
  return { ok: false, deadLink: res.status === 400 };
}

export function LinkFactsView({ facts, ownWorkspace, onOwnWorkspace }) {
  return (
    <Stack spacing={1.5}>
      <Typography variant="body2">
        <WithStrong text={LINK_WORDS.confirms(facts.email)} strong={facts.email} />
      </Typography>
      {facts.joining ? (
        <Notice>
          {LINK_WORDS.joining(facts.joining.site, facts.joining.inviter)}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, cursor: 'pointer' }}>
            <input type="checkbox" checked={ownWorkspace} onChange={(event) => onOwnWorkspace(event.target.checked)} />
            {LINK_WORDS.ownWorkspace}
          </label>
        </Notice>
      ) : null}
    </Stack>
  );
}

LinkFactsView.propTypes = {
  facts: PropTypes.shape({
    email: PropTypes.string.isRequired,
    joining: PropTypes.shape({ site: PropTypes.string.isRequired, inviter: PropTypes.string }),
  }).isRequired,
  onOwnWorkspace: PropTypes.func.isRequired,
  ownWorkspace: PropTypes.bool.isRequired,
};

/** Reads the link once and tells the page what it read (`onRead`: the facts, a dead link, or no answer); says nothing
 *  until it answers. The page keeps its button off until then (review of #1881). */
export default function LinkFacts({ token, ownWorkspace, onOwnWorkspace, onRead }) {
  const [facts, setFacts] = React.useState(null);
  React.useEffect(() => {
    let live = true;
    peekEmailLink(token).then((read) => {
      if (!live) return;
      if (read.ok) setFacts(read);
      onRead(read);
    });
    return () => {
      live = false;
    };
  }, [token, onRead]);
  return facts ? <LinkFactsView facts={facts} ownWorkspace={ownWorkspace} onOwnWorkspace={onOwnWorkspace} /> : null;
}

LinkFacts.propTypes = {
  onOwnWorkspace: PropTypes.func.isRequired,
  onRead: PropTypes.func.isRequired,
  ownWorkspace: PropTypes.bool.isRequired,
  token: PropTypes.string.isRequired,
};
