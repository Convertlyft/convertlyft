import * as React from 'react';
import PropTypes from 'prop-types';
import SimilarPrompt from './SimilarPrompt';

const ApplySimilarDialog = React.lazy(() => import('./ApplySimilarDialog'));

/**
 * The question after a change and its Show me, together (PT9): the room and the SEO grid's drawer
 * both draw this under a change that answered `suggest`. The preview dialog is its own chunk, fetched
 * the first time Show me is pressed. When the dialog closes, MUI returns focus to Show me; once the
 * rule is applied the question is gone and the caller places focus (onApplied).
 */
export default function SimilarFlow({ ws, suggest, onApplied, onDismiss }) {
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => { setOpen(false); }, [suggest]);
  if (!suggest) return null;
  return (
    <>
      <SimilarPrompt suggest={suggest} onShow={() => setOpen(true)} onDismiss={onDismiss} />
      {open && (
        <React.Suspense fallback={null}>
          <ApplySimilarDialog
            ws={ws}
            suggest={suggest}
            onClose={() => setOpen(false)}
            onApplied={(r) => { setOpen(false); onApplied({ ...r, suggest }); }}
          />
        </React.Suspense>
      )}
    </>
  );
}

SimilarFlow.propTypes = {
  onApplied: PropTypes.func.isRequired,
  onDismiss: PropTypes.func.isRequired,
  suggest: PropTypes.object,
  ws: PropTypes.string.isRequired,
};
