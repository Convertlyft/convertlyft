import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';

// One plain card in place of the status, the line and the ways, when the tag
// read is refused. No severity colour: being signed out or not a member is not
// a fault on the owner's site. A blank card must never stand in for "not
// allowed" (app audit 2026-09-30).
export default function InstallRefused({ refusal, onSignIn, onRetry }) {
  return (
    <Card component="section" aria-label={refusal.title} variant="outlined" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Typography component="h3" variant="subtitle2">{refusal.title}</Typography>
      <Typography variant="body2" sx={{ mt: 0.5 }}>{refusal.body}</Typography>
      {refusal.signIn && (
        <Button variant="contained" size="small" sx={{ mt: 1.5 }} onClick={onSignIn}>Sign in again</Button>
      )}
      {refusal.retry && (
        <Button variant="outlined" size="small" sx={{ mt: 1.5 }} onClick={onRetry}>Try again</Button>
      )}
    </Card>
  );
}

InstallRefused.propTypes = {
  onRetry: PropTypes.func,
  onSignIn: PropTypes.func,
  refusal: PropTypes.shape({ body: PropTypes.string, retry: PropTypes.bool, signIn: PropTypes.bool, title: PropTypes.string }).isRequired,
};
