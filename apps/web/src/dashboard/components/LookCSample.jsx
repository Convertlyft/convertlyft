import * as React from 'react';
import Box from '@mui/material/Box';
import CalendarTodayOutlinedIcon from '@mui/icons-material/CalendarTodayOutlined';
import AnswerBanner from '../blocks/AnswerBanner';
import Tile from '../blocks/Tile';
import TileRow from '../blocks/TileRow';
import Section from '../blocks/Section';
import ToDoRow from '../blocks/ToDoRow';
import BarList from '../blocks/BarList';
import EmptyState from '../blocks/EmptyState';
import DetailPanel from '../blocks/DetailPanel';
import FilterBar from '../blocks/FilterBar';
import PhoneBar from '../blocks/PhoneBar';
import { PHONE_ITEMS } from './MenuContent';
import { LOOK_C } from '../../shared-theme/lookC';

/*
 * LOOK C SAMPLE (#/look-c, CVL-388 S7): every shared block once, drawn from FIXED data so
 * the owner's taste check sees the look and nothing else. Not in the sidebar.
 *
 * The site, every figure and every path are MADE UP, for a fictional site on the reserved
 * .example domain (CVL-818). This page ships in the public app bundle, so it must never carry
 * [removed when published: a note that named a real site or a private business detail]
 */
const TODOS = [
  { id: 'pricing', tag: 'fix', title: <><strong>/pricing:</strong> 9.4% (22 of 234) vs home page 18.6%</>, detail: 'At stake: about 20 enquiries per 60 days' },
  { id: 'slow', tag: 'fix', title: 'Home page slow for 1 in 13 loads (64 of 830)' },
  { id: 'chatgpt', tag: 'grow', title: 'ChatGPT visitors enquire 44% (23 of 52)', detail: 'Early signal' },
];

const PAGES = [
  { label: '/', counts: '812 people · 151 enquiries', value: 812 },
  { label: '/pricing', counts: '388 · 41', value: 388 },
  { label: '/services/consultation', counts: '204 · 58', value: 204 },
  { label: '/services/repairs', counts: '131 · 27', value: 131 },
  { label: '/services/installation', counts: '88 · 14', value: 88 },
];

// The real bar's places and icons (MenuContent PHONE_ITEMS), with a sample Fix count.
const PHONE_PLACES = PHONE_ITEMS.map((it) => (it.page === 'insights' ? { ...it, badge: 5 } : it));

const noop = () => {};

export default function LookCSample() {
  const [open, setOpen] = React.useState(null);
  const item = TODOS.find((t) => t.id === open);
  return (
    <Box data-room="look-c" sx={{ display: 'grid', gap: { xs: 2, md: 2.5 }, width: 1 }}>
      <Box component="h1" sx={{ m: 0, fontSize: LOOK_C.type.figure, fontWeight: 650, letterSpacing: '-0.02em' }}>demo-services.example</Box>
      <Box component="p" sx={{ m: 0, fontSize: LOOK_C.type.small, color: 'text.secondary' }}>
        Sample page for the Look C taste check. The site and every figure are made up.
      </Box>
      <FilterBar
        items={[
          { key: 'range', label: 'Last 60 days', icon: <CalendarTodayOutlinedIcon />, onClick: noop },
          { key: 'compare', label: 'vs previous', onClick: noop },
          { key: 'source', label: 'All sources', onClick: noop },
          { key: 'devices', label: 'Phones & computers', onClick: noop },
        ]}
        onFilters={noop}
        live="6 on site now"
      />
      <AnswerBanner>
        Paid visitors on <strong>/pricing</strong> enquire half as often as on your home page.
      </AnswerBanner>
      <TileRow>
        <Tile label="Visits" value="2,140" change="12%" tone="up" vs="vs previous" info="Visits in the period, bots left out." />
        <Tile label="Enquiries" value="362" change="21%" tone="up" vs="vs previous" info="Contact forms sent, calls and WhatsApp taps." />
        <Tile label="Enquiry rate" value="16.9%" change="1.3 pp" tone="up" vs="vs previous" info="Enquiries for every 100 visits." />
        <Tile label="From Google" value="96" change="5%" tone="down" vs="vs previous" info="Visits that came from a Google search." />
      </TileRow>
      <Box sx={{ display: 'grid', gap: { xs: 2, md: 2.5 }, gridTemplateColumns: { xs: '1fr', lg: 'repeat(2, minmax(0, 1fr))' } }}>
        <Section title="What to do">
          {TODOS.map((t) => (
            <ToDoRow key={t.id} tag={t.tag} title={t.title} detail={t.detail} onAction={() => setOpen(t.id)} />
          ))}
        </Section>
        <Section title="Nothing here yet (empty state)">
          <EmptyState title="No good news yet" action={{ label: 'Check again', onClick: noop }}>
            When a page starts doing better than the 60 days before it, it shows here.
          </EmptyState>
        </Section>
      </Box>
      <Section title="Pages that matter">
        <BarList rows={PAGES} />
      </Section>
      <Section title="Phone bottom bar">
        <PhoneBar items={PHONE_PLACES} active="home" onNavigate={noop} onMore={noop} inline />
      </Section>
      <DetailPanel open={Boolean(item)} title={item ? 'What to do · one item' : ''} onClose={() => setOpen(null)}>
        {item && (
          <Box sx={{ display: 'grid', gap: 2 }}>
            <AnswerBanner>{item.title}</AnswerBanner>
            {item.detail && <Box component="p" sx={{ m: 0, fontSize: LOOK_C.type.body }}>{item.detail}</Box>}
            <Box component="p" sx={{ m: 0, fontSize: LOOK_C.type.body, color: 'text.secondary' }}>
              The evidence and the Do line sit here: the rate with its counts, the like-for-like comparison, and the visits to watch.
            </Box>
          </Box>
        )}
      </DetailPanel>
    </Box>
  );
}
