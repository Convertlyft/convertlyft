import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardActionArea from '@mui/material/CardActionArea';
import Collapse from '@mui/material/Collapse';
import Typography from '@mui/material/Typography';
import ExpandLessRoundedIcon from '@mui/icons-material/ExpandLessRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import {
  CARDS_LABEL, MOST_VISITED, NOT_SORTED_PURPOSE, NOT_SORTED_SHORT, NOT_SORTED_TITLE, PAGE_TYPE_NAMES, PAGE_TYPE_PURPOSE,
  STATUS_WORDS, inCustomLine, otherTypes, pagesWord, underParent,
} from '../../internals/pageTypesCopy';
import { cardsOf, visitShare } from '../../internals/pageTypesPage';

/**
 * THE TYPE CARDS (PT8; UX research Design C). What the site is made of: one card per type it has
 * (never an empty one), its plural name and what such pages are for, then pages · share of visits
 * (hidden when the window has no visits, never shown as 0%) · the status mix, and its most visited
 * page. Not sorted yet is its own card, with the plain reason for each page. Past ten cards, the
 * least visited fold under "Other types (N)". A card opens its table in the room.
 *
 * PT24: each of the site's own types is a card of its own — the owner's name, "Under Service pages"
 * in place of the purpose line — opening its own table (`custom:<id>`).
 */
const GRID = { display: 'grid', gap: 1.5, gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(auto-fill, minmax(260px, 1fr))' } };

/** The status mix, each part one unbreakable piece ("Needs you 1" never splits over two lines). */
function mixParts(t) {
  return [['confirmed', t.confirmed], ['estimated', t.estimated], ['needs_you', t.needsYou]]
    .filter(([, x]) => x > 0).map(([k, x]) => `${STATUS_WORDS[k]} ${x.toLocaleString('en-US')}`);
}

function TypeCard({ card, views, onOpen }) {
  const unsorted = card.type === 'not_sorted';
  const name = unsorted ? NOT_SORTED_TITLE : card.custom ? card.custom.name : PAGE_TYPE_NAMES[card.type] ?? card.type;
  const purpose = unsorted ? NOT_SORTED_PURPOSE : card.custom ? underParent(card.custom.parent) : PAGE_TYPE_PURPOSE[card.type];
  const share = visitShare(card.visits ?? 0, views);
  const reasons = unsorted ? Object.entries(card.reasons ?? {}).filter(([, x]) => x > 0) : [];
  return (
    <Card variant="outlined" data-type={card.type} sx={{ display: 'flex', flexDirection: 'column', p: 0 }}>
      <CardActionArea
        onClick={() => onOpen(card.type)}
        sx={{ p: 2, display: 'flex', flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start', flexGrow: 1 }}
      >
        <Typography component="h4" variant="subtitle1" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{name}</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{purpose}</Typography>
        <Typography variant="body2" sx={{ mt: 1.25, fontWeight: 600 }}>
          {pagesWord(card.pages)}
          {share ? ` · ${share}` : ''}
        </Typography>
        {!unsorted && mixParts(card).length > 0 && (
          <Typography variant="body2" sx={{ mt: 0.25 }}>
            {mixParts(card).map((part, i) => (
              <React.Fragment key={part}>
                {i > 0 && ' · '}
                <Box component="span" sx={{ whiteSpace: 'nowrap' }}>{part}</Box>
              </React.Fragment>
            ))}
          </Typography>
        )}
        {reasons.map(([k, x]) => (
          <Typography key={k} variant="body2" sx={{ mt: 0.25 }}>
            {NOT_SORTED_SHORT[k] ?? k} · {x.toLocaleString('en-US')}
          </Typography>
        ))}
        {!unsorted && card.top?.path && (
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1, overflowWrap: 'anywhere' }}>
            {MOST_VISITED} {card.top.path}
          </Typography>
        )}
      </CardActionArea>
      {/* PT24: the pages of your own types under this one, each a way to its own table (outside the card's button). */}
      {(card.children ?? []).length > 0 && (
        <Box sx={{ px: 1, pb: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
          {card.children.map((c) => (
            <Button
              key={c.id}
              size="small"
              onClick={() => onOpen(`custom:${c.id}`)}
              sx={{ textTransform: 'none', textAlign: 'left', overflowWrap: 'anywhere', minHeight: { xs: 44, sm: 0 } }}
            >
              {inCustomLine(c.pages, c.name)}
            </Button>
          ))}
        </Box>
      )}
    </Card>
  );
}
TypeCard.propTypes = { card: PropTypes.object.isRequired, onOpen: PropTypes.func.isRequired, views: PropTypes.number };

export default function TypeCards({ data, onOpen, shares = true }) {
  const [open, setOpen] = React.useState(false);
  const { shown, folded } = cardsOf(data);
  if (shown.length === 0) return null;
  // Mid-crawl a share would be of pages read so far: none is shown until the read is done.
  const views = shares ? data?.views ?? 0 : 0;
  return (
    <Box component="section" aria-label={CARDS_LABEL} sx={{ mt: 3 }}>
      <Box sx={GRID}>
        {shown.map((c) => <TypeCard key={c.type} card={c} views={views} onOpen={onOpen} />)}
      </Box>
      {folded.length > 0 && (
        <>
          <Button
            size="small"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-controls="pt-folded-types"
            startIcon={open ? <ExpandLessRoundedIcon /> : <ExpandMoreRoundedIcon />}
            sx={{ mt: 1.5, minHeight: { xs: 44, sm: 0 } }}
          >
            {otherTypes(folded.length)}
          </Button>
          <Collapse in={open} id="pt-folded-types">
            <Box sx={{ ...GRID, mt: 1.5 }}>
              {folded.map((c) => <TypeCard key={c.type} card={c} views={views} onOpen={onOpen} />)}
            </Box>
          </Collapse>
        </>
      )}
    </Box>
  );
}

TypeCards.propTypes = { data: PropTypes.object, onOpen: PropTypes.func.isRequired, shares: PropTypes.bool };
