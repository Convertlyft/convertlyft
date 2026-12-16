// Settings for the stills (Q51): the reads the Settings room makes, on the fictional
// demo-store.example (fixtures/demo.js rules). The page's own query picks a state:
//   (none)          the lists set, one pattern that matches nothing yet
//   ?rp=empty       nothing set
//   ?rp=readonly    a seat without the Funnels, alerts & tests right
//   ?rp=invalid     the mask list has a pattern the tag could never match (typed, not saved)
let marks = [];
let capture = 'every_visit';
let savedPaths = null; // what a Save stored, read back as the server would
const state = () => new URLSearchParams(globalThis.location?.search ?? '').get('rp') ?? 'set';

const KNOWN = [
  '/', '/products/linen-shirt', '/collections/summer', '/cart', '/account/login', '/account/orders/10482',
  '/account/orders/10477', '/account/addresses', '/checkouts/c/7f3a', '/pages/size-guide', '/admin/preview',
];

export const routes = {
  'GET /connect/recording-paths': () => {
    const s = state();
    const empty = s === 'empty';
    return {
      mask_paths: savedPaths?.mask_paths ?? (empty ? [] : s === 'invalid' ? ['/account/*', 'checkouts/*'] : ['/account/*', '/checkouts/*', '/gift-cards/*']),
      skip_paths: savedPaths?.skip_paths ?? (empty ? [] : ['/admin/*']),
      known: KNOWN,
      may_edit: s !== 'readonly',
      max_patterns: 50,
      tag_src: 'https://convertlyft.example/k/pk_demo_store/tracker.js',
    };
  },
  'POST /connect/recording-paths': (_url, init) => {
    const b = JSON.parse(init?.body ?? '{}');
    savedPaths = { mask_paths: b.mask_paths ?? [], skip_paths: b.skip_paths ?? [] };
    return { status: 'saved', mask_paths: b.mask_paths ?? [], skip_paths: b.skip_paths ?? [], changed: true, message: 'Saved. Your site uses these from its next page view, where its tag is loaded from your own tag address.' };
  },
  // Owner 2026-10-20 "Record every visit": on by default; ?rp=readonly cannot change it.
  'GET /connect/capture': () => ({ capture, may_edit: state() !== 'readonly' }),
  'POST /connect/capture': (_url, init) => {
    const b = JSON.parse(init?.body ?? '{}');
    const before = capture;
    capture = b.capture;
    return { status: 'saved', capture, before, changed: before !== capture, message: capture === 'every_visit' ? 'Saved: visits are recorded, short ones too, from the next page view.' : 'Saved: only the visits that matter are recorded, from the next page view.' };
  },
  'GET /flags': { replay: true, heatmap: false },
  // CVL-388 keep your own visits out: POST marks this device (the signed link); the next read is what ingest
  // reports once the site sent a visit with it (lastSeenAt); DELETE is Undo. A page load starts with none.
  'GET /connect/errors/device-marks': () => ({ marks: marks.map((m) => ({ ...m, lastSeenAt: m.lastSeenAt ?? (m.reads++ > 0 ? '2026-10-12T05:28:00Z' : null) })) }),
  'POST /connect/errors/device-marks': () => {
    const mark = { id: `mk-${marks.length + 1}`, label: 'Unnamed device', createdAt: '2026-10-12T05:27:00Z', lastSeenAt: null, reads: 0 };
    marks.push(mark);
    return { mark: { id: mark.id, label: mark.label }, link: `https://demo-store.example/#cvl_mark=ws.${mark.id}.sig` };
  },
  'DELETE /connect/errors/device-marks': (url) => {
    marks = marks.filter((m) => m.id !== url.searchParams.get('id'));
    return { revoked: true };
  },
  'GET /connect/telegram/link': { linked: false },
  'GET /api/auth/mfa': { enrolled: false },
};
