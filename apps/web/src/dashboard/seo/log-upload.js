// The browser's half of the server-log upload (S29): send the file, and say
// what came back in one sentence.
//
// THE FILE GOES AS IT IS — the raw bytes as the request body, plain or gzip.
// No form wrapper and no file name: the service never sees what the file was
// called, so there is no name it could ever write anywhere.

/** The service's own limit (`LOG_LIMITS.uploadBytes`, pinned equal by
 *  seo-logs-section.test.ts). Checked here too so a file that would be
 *  refused is not sent across the network first. */
export const LOG_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;

/** POST the file. Never throws: a network failure is status 0, the same
 *  "service is not answering" state `seoAction` uses. */
export async function uploadLog(ws, file) {
  try {
    const res = await fetch(`/seo/logs?ws=${encodeURIComponent(ws)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

function sum(requests, state) {
  return Object.values(requests ?? {}).reduce((total, family) => total + (Number(family?.[state]) || 0), 0);
}

/**
 * One sentence for an upload's answer: `{ ok, text }`.
 *
 * A stored upload says what was KEPT, in counts, and says that nothing else
 * was — the sentence an owner needs before he trusts us with the next file.
 * A refusal is the service's own sentence when it sent one.
 */
export function uploadLine({ status, body }) {
  if (status === 200 && body?.status === 'stored') {
    const { lines, coverage, requests } = body;
    const verified = sum(requests, 'verified');
    const unverified = sum(requests, 'unverified');
    const fake = sum(requests, 'fake');
    const unreadable = lines.unreadable > 0 ? ` ${lines.unreadable} could not be read as requests.` : '';
    const otherSites = lines.otherSites > 0 ? ` ${lines.otherSites} were for other sites and were not read.` : '';
    const skipped = body.days?.skipped ?? [];
    const leftAlone = skipped.length > 0
      ? ` ${skipped.join(', ')} overlapped part of an earlier upload without holding all of it, so ` +
        `${skipped.length === 1 ? 'that day was left as it was' : 'those days were left as they were'}. ` +
        'To replace a day, upload a file that holds the whole of it.'
      : '';
    return {
      ok: true,
      text:
        `Read ${lines.read} lines from ${coverage.from} to ${coverage.to}.${unreadable}${otherSites} ` +
        `Kept counts of the requests that claimed to be Google: ${verified} verified as Google, ` +
        `${unverified} that could not be checked, and ${fake} that were not Google. ` +
        `Nothing else in the file was kept.${leftAlone}`,
    };
  }
  if (body?.reason) return { ok: false, text: body.reason };
  if (status === 0) {
    return { ok: false, text: 'The part of Convertlyft that reads your site is not answering right now, so nothing was stored.' };
  }
  if (status === 401 || status === 403) {
    return { ok: false, text: 'This account cannot upload logs for this site. Sign in as its owner and try again.' };
  }
  return { ok: false, text: 'That upload did not complete. Nothing was stored.' };
}
