import { anyObj, arr, bool, dateWindow, evidence, int, num, obj, oneOf, result, str, t, type ToolOutputSchema } from './output-schema-kit';

/**
 * Agent Surface S7 — what `cvl_heatmap` returns (`apps/mcp-server/lib/tools/heatmap.ts`).
 * Spread into `CATALOGUE_OUTPUT_SCHEMAS`. The picture's bytes never reach
 * structured content: the door lifts them into an image block and leaves
 * `screenshot: { mime_type, attached }` behind.
 */
const element = obj(
  {
    rank: int,
    selector: { ...str, description: 'The clicked element and its parent, as tag.class<tag.class.' },
    label: { ...t('string', 'null'), description: 'The words most often on the element. The visitor’s page, quoted.' },
    clicks: int,
    visits: int,
    share: { ...num, description: 'This element’s clicks over all clicks on the page and device, 0 to 1.' },
    dead_clicks: int,
    on_picture: { ...bool, description: 'Ready only: the element is drawn on the picture (numbered when rank is 1–5).' },
    not_placed: { ...bool, description: 'True when the element had no pointer samples, so it is not placed or drawn; not_placed_note says it once.' },
  },
  ['rank', 'selector', 'label', 'clicks', 'visits', 'share', 'dead_clicks'],
);

const counted = obj({ clicks: int, visits: int }, ['clicks', 'visits']);

export const HEATMAP_OUTPUT_SCHEMAS: Readonly<Record<string, ToolOutputSchema>> = {
  cvl_heatmap: result(
    {
      evidence: evidence('measured'),
      path: str,
      window: dateWindow,
      device: oneOf('desktop', 'mobile'),
      device_chosen_by: { ...oneOf('asked', 'more_visits'), description: 'more_visits: no device was asked for, so the one with more visits in the window was used.' },
      visits_by_device: obj({ desktop: int, mobile: int }, ['desktop', 'mobile']),
      status: {
        ...oneOf('ready', 'not_enough_data', 'no_screenshot', 'picture_unavailable', 'data_only'),
        description: 'ready: the picture is attached. not_enough_data: under 30 clicks, nothing drawn. no_screenshot: no screenshot yet (capture says what was asked). picture_unavailable: note says why. data_only: picture: false was asked, so none was drawn.',
      },
      sample: obj({ clicks: int, visits: int, visits_that_clicked: int, minimum_clicks: int }, ['clicks', 'visits', 'visits_that_clicked', 'minimum_clicks']),
      counts: str,
      top_elements: arr(element),
      scroll_depth: arr(obj({ depth_pct: int, visits: int, share: { ...num, description: 'Of visits_with_scroll_reading.' } }, ['depth_pct', 'visits', 'share'])),
      visits_with_scroll_reading: int,
      visits_without_scroll_reading: int,
      rage_clicks: counted,
      dead_clicks: counted,
      picture: {
        ...t('object', 'null'),
        description: 'Ready only: the attached picture — size, the band of the page it shows (shows.from_px to shows.to_px of page_height_px), and which ranks are numbered on it.',
      },
      capture: { ...anyObj, description: 'no_screenshot only: whether the page was put in the capture queue now, and why not when it was not.' },
      screenshot: { ...obj({ mime_type: str, attached: str }), description: 'Ready only: the picture travels as an image content block beside this result.' },
      note: str,
      not_placed_note: str,
    },
    ['evidence', 'path', 'window', 'device', 'device_chosen_by', 'visits_by_device', 'status', 'sample', 'counts', 'top_elements', 'scroll_depth', 'rage_clicks', 'dead_clicks', 'picture'],
  ),
};
