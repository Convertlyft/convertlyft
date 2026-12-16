import * as React from 'react';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import { AFFILIATES } from '../../../../../packages/db/src/owner-words';
import { useSessionIdentity } from '../internals/useSessionIdentity';

// CVL-591 (CVL-585 S3; owner grill Q11): the app's one link to the affiliate program, in the account area. For anyone
// signed in, never during view-as: an admin's read-only view of someone else's account (provider 'view-as').
export default function AffiliatesLink() {
  const { provider } = useSessionIdentity();
  if (!provider || provider === 'view-as') return null;
  return (
    <Box sx={{ px: 2, py: 1 }}>
      <Link href="/affiliates" target="_blank" rel="noopener" underline="hover" variant="body2">
        {AFFILIATES.menuItem}
      </Link>
    </Box>
  );
}
