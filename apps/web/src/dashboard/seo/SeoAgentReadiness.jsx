import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import {
  LEVEL_DISCLAIMER, READINESS_MESSAGES, adoptionLine, checkNote, checkResult, countsLine, formulaLine, ladderLine,
  levelHeldLine, levelNotMeasuredLine, levelRule, lighthouseLine, pillarCaption, plural, sectionTally,
} from './agent-words';
import TableScroll from '../components/TableScroll';
import { PIN_FIRST } from './phone-table';
import { fmtDate } from './room/format';
import { roomAction } from './room/api';

/**
 * AGENT READINESS (crawler S38): the level, the health per adopted pillar,
 * the formula they were computed with, and all 103 checks in nine sections.
 *
 * Every number and state is the crawler's, stored with the crawl; this only
 * lays them out in the room's words. A pillar the site never adopted says so
 * instead of a number, and a check this crawler does not run, or could not
 * run on this crawl, says that in its own row — none of them reads as a pass.
 *
 * S39: the words themselves live in agent-words.js, because the free
 * /agent-readiness tool on the marketing site says the same things about the
 * same assessment and must not say them differently.
 */

function Level({ a }) {
  return (
    <Box data-evidence="agent-level">
      <Typography variant="subtitle1" component="h3">Agent level</Typography>
      {a.level?.code ? (
        <>
          <Typography variant="h5" component="p" sx={{ mt: 0.5 }}>{`${a.level.code} · ${a.level.name}`}</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{levelRule(a, a.level.code)}</Typography>
          {levelHeldLine(a.level) ? (
            <Typography variant="body2" sx={{ mt: 0.5 }}>{levelHeldLine(a.level)}</Typography>
          ) : null}
        </>
      ) : (
        <Typography variant="body2" sx={{ mt: 0.5 }}>{a.level?.reason ?? 'Not assessed.'}</Typography>
      )}
      {levelNotMeasuredLine(a.level) ? (
        <Typography variant="body2" sx={{ mt: 0.5 }}>{levelNotMeasuredLine(a.level)}</Typography>
      ) : null}
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1 }}>
        {LEVEL_DISCLAIMER}
      </Typography>
      <Stack component="ul" spacing={0.25} sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
        {(a.levels ?? []).map((l) => (
          <Typography key={l.code} component="li" variant="caption" sx={{ color: 'text.secondary' }}>
            {ladderLine(l)}
          </Typography>
        ))}
      </Stack>
    </Box>
  );
}
Level.propTypes = { a: PropTypes.object.isRequired };

function Pillars({ a }) {
  return (
    <Box data-evidence="agent-health">
      <Typography variant="subtitle1" component="h3">Health per pillar</Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 1.5, mt: 1 }}>
        {(a.pillars ?? []).map((p) => (
          <Box key={p.code}>
            <Typography variant="subtitle2" component="p">{p.name}</Typography>
            <Typography variant="body1" component="p">{p.display}</Typography>
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
              {pillarCaption(p)}
            </Typography>
          </Box>
        ))}
      </Box>
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1.5 }}>
        {formulaLine(a)}
      </Typography>
      <Stack component="ul" spacing={0.25} sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
        {Object.entries(a.adoption ?? {}).map(([code, rule]) => (
          <Typography key={code} component="li" variant="caption" sx={{ color: 'text.secondary' }}>
            {adoptionLine(a, code, rule)}
          </Typography>
        ))}
      </Stack>
    </Box>
  );
}
Pillars.propTypes = { a: PropTypes.object.isRequired };

function Lighthouse({ lh, zero, more }) {
  if (!lh) return null;
  return (
    <Box data-evidence="lighthouse">
      <Typography variant="body2">{lighthouseLine(lh)}</Typography>
      {zero?.length ? (
        <Stack component="ul" spacing={0.25} sx={{ m: 0, mt: 0.5, pl: 2.5 }} aria-label="Pages scoring 0">
          {zero.map((path) => (
            <Typography key={path} component="li" variant="caption" sx={{ fontFamily: 'fontFamilyMono', wordBreak: 'break-all' }}>
              {path}
            </Typography>
          ))}
        </Stack>
      ) : null}
      {more ? (
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>{`and ${plural(more, 'more page', 'more pages')} scoring 0.`}</Typography>
      ) : null}
    </Box>
  );
}
Lighthouse.propTypes = { lh: PropTypes.object, zero: PropTypes.array, more: PropTypes.number };

function Section({ s }) {
  return (
    <Accordion variant="outlined" disableGutters>
      <AccordionSummary expandIcon={<ExpandMoreIcon />}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexGrow: 1, pr: 2, flexWrap: 'wrap' }}>
          <Typography variant="body2" sx={{ flexGrow: 1 }}>{`${s.n} · ${s.title}`}</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{sectionTally(s)}</Typography>
        </Stack>
      </AccordionSummary>
      <AccordionDetails>
        <TableScroll label={s.title}>
          <Table size="small" sx={PIN_FIRST}>
            <TableHead>
              <TableRow>
                <TableCell>Check</TableCell>
                <TableCell>What it looks at</TableCell>
                <TableCell>On this crawl</TableCell>
                <TableCell>Why, or what was seen</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {s.checks.map((c) => (
                <TableRow key={c.id} data-check-id={c.id}>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{c.id}</TableCell>
                  <TableCell>{c.measures}</TableCell>
                  <TableCell>{checkResult(c)}</TableCell>
                  <TableCell sx={{ color: 'text.secondary' }}>{checkNote(c)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableScroll>
      </AccordionDetails>
    </Accordion>
  );
}
Section.propTypes = { s: PropTypes.object.isRequired };

/** The Agent readiness section. `readiness` is agentRoom(...).readiness. */
/**
 * CVL-461 S17 — WHEN THE SITE'S PROBES WERE SENT (owner D11). A crawl reuses an earlier crawl's probes for 7 days while
 * robots.txt is unchanged, so the card says the date they were sent, and Check now crawls with them sent fresh. Shown
 * only when the crawl recorded the date (the crawler's SPIDER_SITE_PROBE_CACHE).
 */
export function CheckedOn({ checkedAt, reused, ws }) {
  const [said, setSaid] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const checkNow = React.useCallback(async () => {
    setBusy(true);
    try {
      const r = await roomAction('run-audit', ws, { check_fresh: true });
      setSaid(r.ok ? 'A new crawl has started and checks again. The result shows here when it finishes.' : (r.reason ?? 'The new crawl could not be started just now. Try again in a minute.'));
    } catch {
      setSaid('The new crawl could not be started just now. Try again in a minute.');
    } finally {
      setBusy(false);
    }
  }, [ws]);
  return (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap', mt: 0.5 }} data-evidence="agent-checked-on">
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {/* The UTC day, as the crawler and the MCP answer say it (owner: dates are UTC). */}
        {`Checked on ${fmtDate(String(checkedAt).slice(0, 10))}${reused ? ', by an earlier crawl of this site (its robots.txt was the same at both crawls)' : ''}.`}
      </Typography>
      {ws ? <Button size="small" variant="outlined" disabled={busy} onClick={checkNow}>Check now</Button> : null}
      {said ? <Typography variant="body2" role="status">{said}</Typography> : null}
    </Stack>
  );
}
CheckedOn.propTypes = { checkedAt: PropTypes.string.isRequired, reused: PropTypes.bool, ws: PropTypes.string };

export default function SeoAgentReadiness({ readiness, ws = '' }) {
  const a = readiness;
  return (
    <Card variant="outlined" component="section" aria-labelledby="agent-readiness-title">
      <CardContent>
        <Typography id="agent-readiness-title" variant="h6" component="h2">Agent readiness</Typography>
        {readiness?.checkedAt ? <CheckedOn checkedAt={readiness.checkedAt} reused={readiness.reused} ws={ws} /> : null}
        {a?.reason ? (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }} data-empty-reason={a.reason}>
            {READINESS_MESSAGES[a.reason] ?? READINESS_MESSAGES['no-assessment']}
          </Typography>
        ) : (
          <Stack spacing={2.5} sx={{ mt: 1 }}>
            {a.partial ? (
              <Typography variant="body2">{`This covers part of the site only: ${a.partial}.`}</Typography>
            ) : null}
            <Level a={a} />
            <Pillars a={a} />
            <Lighthouse lh={a.lighthouse} zero={a.scoringZero} more={a.moreScoringZero} />
            <Box>
              <Typography variant="subtitle1" component="h3">The 103 checks, in nine sections</Typography>
              {a.counts ? (
                <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>
                  {countsLine(a.counts)}
                </Typography>
              ) : null}
              <Stack spacing={1} sx={{ mt: 1 }}>
                {(a.sections ?? []).map((s) => <Section key={s.n} s={s} />)}
              </Stack>
            </Box>
          </Stack>
        )}
      </CardContent>
    </Card>
  );
}

SeoAgentReadiness.propTypes = {
  readiness: PropTypes.object,
  ws: PropTypes.string,
};
