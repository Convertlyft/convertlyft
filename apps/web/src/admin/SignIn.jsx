import * as React from 'react';
import { useLogin } from 'react-admin';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Typography from '@mui/material/Typography';
import { refusalText } from './lib/copy';

// Admin sign-in: Google only (decisions doc §2, R2). The callback lands a
// refusal back here as #/login?error=<reason>.
export default function SignIn() {
  const login = useLogin();
  const refusal = React.useMemo(() => refusalText(window.location.hash), []);
  return (
    <Box sx={{ minHeight: '100vh', display: 'grid', placeItems: 'center', p: 2 }}>
      <Card sx={{ width: '100%', maxWidth: 380 }}>
        <CardContent>
          <Typography variant="h5" component="h1" gutterBottom>
            Convertlyft admin
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Sign in with the Google account that runs Convertlyft. An authenticator code is asked next.
          </Typography>
          {refusal ? (
            <Alert severity="error" sx={{ mb: 2 }}>
              {refusal}
            </Alert>
          ) : null}
          <Button fullWidth variant="contained" onClick={() => login({})}>
            Continue with Google
          </Button>
        </CardContent>
      </Card>
    </Box>
  );
}
