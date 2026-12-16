// [removed when published: a note that named a real site or a private business detail]
// and 2.48 both serve: data.columns[].tasks plus data.plannedTasks and data.archivedTasks, deduped by id. GET
// /project/{id} stopped carrying `tasks` after 2.12 (upgrade dry run 2026-10-18), so every reader of it would see an
// empty board without an error. A 2.48 list may defer a long description (descriptionDeferred): read it with GET /task/{id}.
// get(path) returns the parsed JSON of GET <api base><path>.
export async function listProjectTasks(get, projectId) {
  const seen = new Map();
  for (let page = 1; page <= 50; page++) {
    const d = (await get(`/task/tasks/${projectId}?limit=100&page=${page}`))?.data ?? {};
    const before = seen.size;
    for (const t of [...(d.columns ?? []).flatMap((c) => c.tasks ?? []), ...(d.plannedTasks ?? []), ...(d.archivedTasks ?? [])]) seen.set(t.id, t);
    if (seen.size === before) break;
  }
  return [...seen.values()];
}
