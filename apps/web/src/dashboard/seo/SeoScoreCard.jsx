import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { MEASURED_WORDS, scoreView } from './score-view';

/**
 * THE SITE SCORE (crawler S21): the overall, never without its weakest pillar,
 * then the four pillars, then what to fix first and what each fix is worth.
 *
 * The room used to refuse a score, and said why: every tool leads with a number
 * out of 100 computed from a weighting nobody publishes. This one is published
 * — the formula, its caps and its version travel with the crawl; the caps are
 * printed here and the version is kept on the element (CVL-890) — and it is
 * the crawler's number, rendered as the crawler wrote it. A
 * pillar that could not be measured well enough says Partial or Not assessed
 * instead of a number, because a number we are not sure of reads as one we are.
 *
 * All the reading is score-view.js; this only lays it out.
 */

/**
 * WHY A SITE-WIDE CRITICAL WAS PRICED AS A WARNING, by the crawler's reason —
 * never "it was fetched again" when it was not (a logged-in crawl, a run with
 * the second look switched off, a finding no second fetch can answer).
 */
const UNCONFIRMED = {
  'not-raised-again': 'not found again when some of its pages were fetched a second time, so priced as a warning',
  'sample-not-fetched': 'a page fetched a second time did not come back, so priced as a warning',
  'recheck-failed': 'the second look at its pages could not run, so priced as a warning',
  'logged-in-run': 'not looked at a second time: a logged-in crawl is never fetched again, so priced as a warning',
  'recheck-switched-off': 'not looked at a second time on this crawl, so priced as a warning',
};
const UNCONFIRMED_OTHER = 'could not be looked at a second time, so priced as a warning';

const TAGS = (fix) => [
  fix.template ? 'one layout fix' : null,
  fix.indicative ? 'an estimate: this check infers it' : null,
  fix.unconfirmed ? (UNCONFIRMED[fix.recheck] ?? UNCONFIRMED_OTHER) : null,
].filter(Boolean);

function worth(fix, capped) {
  if (fix.floored) return `costs ${fix.deduction} points in ${fix.pillar}, which is at 0 with more against it than this alone`;
  // CVL-793: a capped overall does not move with a fix; its pillar does.
  if (fix.inOverall && capped) return `worth ${fix.pillarPoints} points in ${fix.pillar}`;
  if (fix.inOverall) return `worth ${fix.points} points`;
  return `worth ${fix.pillarPoints} points in ${fix.pillar}, which is not in the overall`;
}

/** What the points beside each fix add up to. CVL-793: on a capped overall they are pillar points (the
 *  crawler's docs/score-formula.md, "Fix first"). */
const points = (capped) => (capped
  ? `This overall is capped at ${capped.at}, so the points beside each fix are its pillar’s: they add up while the `
    + `pillar is above 0, and the overall stays at ${capped.at} until the average of the pillars falls below it. `
  : 'The points beside each fix add up while its pillar is above 0. ');

/** The rules, with the numbers this score was computed with — the crawler's,
 *  published on the score — so a formula with other caps prints other numbers. */
function explainer(p, capped) {
  if (!p?.caps) return '';
  // CVL-793: pillar-ledger-3 publishes curve 1 (linear); older scores keep their square root.
  const curve = p.curve === 1 ? 'in proportion to'
    : p.curve === 0.5 ? 'scaled by the square root of' : `scaled by the power ${p.curve} of`;
  // CVL-793: the small-crawl cap, only when the score publishes one.
  const cap = p.fewPagesBelow && p.fewPagesCap
    ? `A crawl that scored fewer than ${p.fewPagesBelow} pages has its overall capped at ${p.fewPagesCap}. ` : '';
  return `How it is worked out: a critical problem costs at most ${p.caps.critical} points and a warning at most `
    + `${p.caps.warning}, ${curve} the share of pages it affects; notices cost ${p.caps.info}. A check that `
    + 'could not run counts as neither a pass nor a fail, and a pillar where fewer than '
    + `${p.partialBelowPercent}% of its checks could run reads Partial. ${cap}${points(capped)}`
    + 'It measures problems the crawl can detect: it is not a Google ranking factor, '
    + 'and 100 is not the goal. ';
}

export default function SeoScoreCard({ score, crawler, fullAudit = null, pending = null }) {
  const view = scoreView(score, crawler);
  if (!view) {
    return (
      <Card variant="outlined">
        <CardContent>
          <Typography variant="h6">Site score</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
            {/* CVL-604: a scan still running has no score yet; the caller says when it comes (its own words). */}
            {pending ?? (
              <>
                The crawler sent no score for this crawl, so none is shown. That is not a clean result: nothing
                here was scored.
              </>
            )}
          </Typography>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="h6">Site score</Typography>
        <Typography variant="h5" component="p" sx={{ mt: 1 }}>{view.headline.text}</Typography>
        {/* CVL-793 Q2 (owner "Go B"): how much of the formula this crawl measured, and, where the surface has one, the
            place to run the rest. */}
        {view.measured ? (
          <Typography variant="body2" sx={{ mt: 0.5 }}>
            {MEASURED_WORDS.measured.replace('{ran}', String(view.measured.ran)).replace('{total}', String(view.measured.total))}
            {fullAudit && view.measured.ran < view.measured.total ? <>{' · '}<Link href={fullAudit}>{MEASURED_WORDS.fullAudit}</Link></> : null}
          </Typography>
        ) : null}
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
          {view.pillarsInOverall > 0
            ? `The average of the ${view.pillarsInOverall} pillar${view.pillarsInOverall === 1 ? '' : 's'} this crawl could score, `
              + 'with the weakest named beside it. '
            : ''}
          Each pillar starts at 100 and loses points for what the crawl found, more for problems on the pages that
          matter most{view.clicks ? ' (the ones your site points to most, and the ones Search Console says earn clicks)' : ' (the ones your site points to most)'}.
        </Typography>

        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 1.5, mt: 2 }}>
          {view.pillars.map((p) => (
            <Box key={p.code}>
              <Typography variant="subtitle2" component="p">{p.name}</Typography>
              <Typography variant="body1">{p.display}</Typography>
              <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                {p.question} {`${p.ran} of ${p.total} checks ran.`}
                {p.floored ? ` At 0, with ${p.floored} points of problems against it.` : ''}
              </Typography>
            </Box>
          ))}
        </Box>

        {view.fixFirst.length > 0 ? (
          <Box sx={{ mt: 2 }}>
            <Typography variant="subtitle1" component="p">Fix first</Typography>
            <Stack spacing={1} sx={{ mt: 0.5 }}>
              {view.fixFirst.map((fix) => (
                <Box key={fix.id}>
                  <Typography variant="body2">{`${fix.title} — ${worth(fix, view.capped)}`}</Typography>
                  <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                    {[fix.pillar,
                      fix.siteLevel ? 'about the whole site' : `on ${fix.pagesAffected} of ${fix.pagesMeasured} pages checked`,
                      ...TAGS(fix)].filter(Boolean).join(' · ')}
                  </Typography>
                </Box>
              ))}
            </Stack>
            {view.moreFixes > 0 ? (
              <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
                {`${view.moreFixes} more priced problem${view.moreFixes === 1 ? '' : 's'} not listed here.`}
              </Typography>
            ) : null}
          </Box>
        ) : null}

        {/* CVL-890 (owner, 13 Nov 2026): the formula's id and the catalogue's are not words for an owner. They stay on
            the element for support, as the crawl's stored score has them (score.formula, score.catalogue). */}
        <Typography variant="caption" data-formula={view.formula} data-catalogue={view.catalogue} sx={{ color: 'text.secondary', display: 'block', mt: 2 }}>
          {explainer(view.published, view.capped)}
        </Typography>
      </CardContent>
    </Card>
  );
}

SeoScoreCard.propTypes = {
  /** The crawler's stored score (summary.score), or null. */
  score: PropTypes.object,
  /** The crawler build's verdict (summary.crawler), the second gate. */
  crawler: PropTypes.object,
  /** CVL-793 Q2: where this surface runs the full audit (the free result: /start). Without it, no link. */
  fullAudit: PropTypes.string,
  /** CVL-604: the free scan still running: said instead of "the crawler sent no score" (no partial score is made). */
  pending: PropTypes.string,
};
