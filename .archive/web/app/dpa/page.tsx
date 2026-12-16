import type { Metadata } from 'next';
import { LegalDoc } from '../legal-doc';

// Built once at `next build` — the markdown is read from disk, so nothing
// here may run per request.
export const dynamic = 'force-static';

export const metadata: Metadata = { title: 'Data Processing Agreement — Convertlyft' };

export default function Page() {
  return <LegalDoc slug="dpa" />;
}
