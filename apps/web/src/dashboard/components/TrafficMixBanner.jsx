import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import AnswerBanner from '../blocks/AnswerBanner';
import { freshData, mixAnswer } from '../internals/analyticsModel';
import { useLiveJson } from '../internals/useLiveJson';

/**
 * CVL-388 S7-2 follow-up (approved app-11, the SEO Overview's bottom band): a fact from Traffic shown in another room —
 * the source that brings the biggest share of visits over the same days. Real counts from /analytics (the Traffic room's
 * own read); nothing while it loads, fails, or has too few visits to say it.
 */
export default function TrafficMixBanner({ ws, from, to }) {
  const { data } = useLiveJson(ws && from && to ? `/analytics?ws=${ws}&from=${from}&to=${to}` : null);
  // CVL-832: a stale answer (its age shows nowhere here) says nothing, as a refused one.
  const answer = freshData(data) ? mixAnswer(data, from, to) : null;
  if (!answer) return null;
  return (
    <Box data-band="traffic-mix">
      <AnswerBanner block="band"><Box component="strong">{answer.lead}</Box>{answer.text}</AnswerBanner>
    </Box>
  );
}

TrafficMixBanner.propTypes = { ws: PropTypes.string, from: PropTypes.string, to: PropTypes.string };
