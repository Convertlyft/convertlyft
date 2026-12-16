import PropTypes from 'prop-types';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { DESK } from '../../../../../../packages/db/src/owner-words';

/**
 * CVL-942 — the desk's working area: the worksheet, then Convertlyft's panel, whose edge drags and which folds to a thin
 * rail on a wide screen (owner, 16 Nov); stacked on a phone. `beside` (owner, 18 Nov; the owner's pick "beside your
 * work"): a content brief between the two, the worksheet narrowing and staying usable; on a phone it is a sheet over
 * the page (deskStylesMore.js).
 */
export default function DeskWork({ wide, folded, railPx, aiRef, layout, onAiResize, stage, side, beside = null }) {
  const work = beside ? <div className="with-brief">{stage}{beside}</div> : stage;
  if (!wide) return <div className="work">{work}{side}</div>;
  return (
    <div className="work-fit">
      <Group id="cvl-desk-work" className="work" orientation="horizontal" defaultLayout={layout.defaultLayout} onLayoutChanged={layout.onLayoutChanged} style={{ overflow: 'visible' }}>
        <Panel id="stage" minSize={480}>{work}</Panel>
        <Separator aria-label={DESK.rail.resize} className="work-sep" />
        <Panel id="ai" panelRef={aiRef} collapsible collapsedSize={railPx} minSize={300} maxSize={520} defaultSize={folded ? railPx : 360} onResize={onAiResize}>
          {side}
        </Panel>
      </Group>
    </div>
  );
}
DeskWork.propTypes = {
  wide: PropTypes.bool.isRequired, folded: PropTypes.bool, railPx: PropTypes.number.isRequired, aiRef: PropTypes.object.isRequired, layout: PropTypes.object.isRequired,
  onAiResize: PropTypes.func.isRequired, stage: PropTypes.node.isRequired, side: PropTypes.node.isRequired, beside: PropTypes.node,
};
