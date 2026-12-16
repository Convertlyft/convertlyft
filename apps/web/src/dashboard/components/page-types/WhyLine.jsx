import PropTypes from 'prop-types';
import Typography from '@mui/material/Typography';
import { whyFor } from '../../internals/pageTypesCopy';

/**
 * Why a page reads as a type, in PAGE FACTS the owner can check for themselves ("Has a price and an
 * Add to cart button", "Address starts with /collections/"): packages/db/src/page-types/why.ts, never
 * how it was decided. `facts` is either a reading's codes, or the store's {type: codes} with `type`.
 * Nothing when the page holds no fact for it.
 */
export default function WhyLine({ facts, type, sx }) {
  const line = Array.isArray(facts) ? whyFor({ t: facts }, 't') : whyFor(facts, type);
  if (!line) return null;
  return (
    <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0, ...sx }}>
      {line}
    </Typography>
  );
}

WhyLine.propTypes = {
  facts: PropTypes.oneOfType([PropTypes.array, PropTypes.object]),
  sx: PropTypes.object,
  type: PropTypes.string,
};
