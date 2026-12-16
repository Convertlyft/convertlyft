import * as React from 'react';
import PropTypes from 'prop-types';
import { useRoomRead } from '../../seo/room/api';
import { POLL_MS } from '../../seo/room/screens/BriefDrawer';
import { pathOf } from '../../seo/room/format';
import { visibleInterval } from '../../internals/visible-interval';
import { briefProgress } from '../../internals/deskBrief';
import { DESK, SEO_BRIEFS as BW } from '../../../../../../packages/db/src/owner-words';
import { Mark } from './DeskPanes';

const B = DESK.brief;
const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));

/** One brief's read (/seo/brief), read again every POLL_MS (never in a hidden tab) while it is being made. */
export function useBrief(ws, { keyword, market = null, page = null }) {
  const [tick, setTick] = React.useState(0);
  const read = useRoomRead('brief', ws, { keyword, market, page }, tick);
  const p = briefProgress(read.data);
  React.useEffect(() => (p.state === 'working' ? visibleInterval(() => setTick((t) => t + 1), POLL_MS) : undefined), [p.state]);
  return { ...read, p, refresh: () => setTick((t) => t + 1) };
}

/** "4 facts needed": the SEO room's own words for the facts only the owner has; none, nothing said. */
export const factsLine = (facts) => (facts === 1 ? BW.factNeeded : facts > 1 ? fill(BW.factsNeeded, { n: facts }) : null);
const readyLine = (facts) => [B.ready, factsLine(facts)].filter(Boolean).join(' · ');

/**
 * CVL-942 (owner, 18 Nov: "we have somewhere that says brief generating … once a Brief is generated it says review
 * brief"): a brief Convertlyft started or read, in What they did. While it is made it says which of the SEO room's four
 * steps it is on; once written, Ready to review with the facts it needs, and Review brief opens it beside the worksheet.
 */
export default function DeskBriefCard({ ws, item, when = '', onReview }) {
  const { data, p } = useBrief(ws, item);
  const page = data?.page ?? item.page; // the read knows the page when Convertlyft named only the search
  const said = p.state === 'working' ? fill(B.step, { stage: p.label, n: p.n })
    : p.state === 'ready' ? readyLine(p.facts)
      : { failed: BW.failed, thin: BW.thin, notWritten: BW.failed, none: B.none }[p.state] ?? '';
  const canReview = ['ready', 'failed', 'thin', 'notWritten'].includes(p.state);
  return (
    <li className="it found brief" data-brief-card={item.keyword} data-key={item.key}>
      <div className="fc">
        <div className="fh"><span className="tag grow">{BW.briefHeading}</span>{page || data ? <span className="ev">{page ? pathOf(page) : BW.newPage}</span> : null}</div>
        <p>“{item.keyword}”</p>
        <p className="bstep" role="status">{said}</p>
        {p.state === 'working' ? <span className="bbar" aria-hidden="true"><i style={{ width: `${p.n * 25}%` }} /></span> : null}
        <div className="ff">
          <span className="by"><Mark />{DESK.who}{when ? <> · <time>{when}</time></> : null}</span>
          {canReview ? <button className="add" type="button" onClick={(e) => onReview(item, e.currentTarget)}>{B.review}</button> : null}
        </div>
      </div>
    </li>
  );
}
DeskBriefCard.propTypes = { ws: PropTypes.string.isRequired, item: PropTypes.object.isRequired, when: PropTypes.string, onReview: PropTypes.func.isRequired };
