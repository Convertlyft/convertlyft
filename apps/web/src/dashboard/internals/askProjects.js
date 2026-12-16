// D15 — PROJECTS ON THE PAGE, decided without a DOM.
//
// A project groups threads, pins and instructions. It does NOT narrow what Ask
// can see — that is enforced on the server, and these functions exist so the
// page cannot accidentally imply otherwise either.

/** The chip row: "All · ‹project› · + New project". `All` is first and is the
 *  site itself, which is where a thread with no project lives. */
export function projectChips(projects) {
  const rows = Array.isArray(projects) ? projects : [];
  return [
    { id: null, label: 'All' },
    ...rows.map((p) => ({ id: p.id, label: p.name })),
    { id: 'new', label: '+ New project' },
  ];
}

/**
 * WHETHER THE FEED SHOWS.
 *
 * Only under All. The signals behind a card are site-wide — an insight about
 * /cart is about the site, not about whichever project somebody filed a thread
 * under — so showing the same feed inside every project would imply a split
 * that does not exist, and showing a subset would need a mapping nobody has.
 */
export function feedShows(projectId) {
  return projectId === null || projectId === undefined;
}

/** The composer's placeholder on a project page. */
export function projectComposer(name) {
  const clean = String(name ?? '').trim();
  return clean === '' ? 'Ask about your site…' : `Ask anything about ${clean}`;
}

/** The threads to list: a project's own, or everything under All. */
export function threadsIn(conversations, projectId) {
  const rows = Array.isArray(conversations) ? conversations : [];
  if (feedShows(projectId)) return rows;
  return rows.filter((c) => c.project_id === projectId);
}
