import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { NOT_NOW, SHOW_ME, similarQuestion } from '../../internals/pageTypesCopy';

/**
 * THE QUESTION AFTER A CHANGE (PT9; UX research "apply to similar pages?", owner ruling F-Q6): one page
 * changed, and at least two others share its folder or were built like it. "Are all pages under
 * /services/ Service pages?" — Show me opens the preview; Not now lets it go. Spoken once when it
 * appears (a polite live region), never a modal over the owner's work.
 */
export default function SimilarPrompt({ suggest, onShow, onDismiss }) {
  const question = similarQuestion(suggest, suggest.type);
  return (
    <Box
      data-similar={suggest.kind}
      sx={{
        mt: 2, p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper',
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2, rowGap: 1,
      }}
    >
      <Typography role="status" variant="body2" sx={{ fontWeight: 600, flex: '1 1 240px', minWidth: 0, overflowWrap: 'anywhere' }}>
        {question}
      </Typography>
      <Stack direction="row" spacing={1}>
        <Button size="small" variant="outlined" onClick={onShow} sx={{ minHeight: { xs: 44, sm: 30 } }}>{SHOW_ME}</Button>
        <Button color="inherit" size="small" onClick={onDismiss} sx={{ minHeight: { xs: 44, sm: 30 } }}>{NOT_NOW}</Button>
      </Stack>
    </Box>
  );
}

SimilarPrompt.propTypes = {
  onDismiss: PropTypes.func.isRequired,
  onShow: PropTypes.func.isRequired,
  suggest: PropTypes.shape({ kind: PropTypes.string, pattern: PropTypes.string, example: PropTypes.string, type: PropTypes.string }).isRequired,
};
