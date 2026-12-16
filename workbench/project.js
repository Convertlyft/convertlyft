// A notebook project: a folder for saved entries.
// ponytail: the project lives at the front of the title, "[Project] Title", so the lab needs no new
// column. It becomes a real `project` column when the workbench moves into the app (CVL-994). A title
// someone starts with "[x] " themselves reads as project x.
export const PROJECT_MAX = 60, TITLE_MAX = 200;
const RE = /^\[([^[\]]{1,60})\] ([\s\S]+)$/;

/** A project name as it may be kept: no brackets, single spaces, at most 60 characters; null when nothing is left. */
export const projectName = (v) => String(v ?? '').replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, PROJECT_MAX).trim() || null;

/** A stored title as its project (or null) and the name people read. */
export function split(title) {
  const m = RE.exec(title || '');
  return m ? { project: m[1], name: m[2] } : { project: null, name: title || '' };
}

/** The title to store for a name in a project (or in none). Never longer than a title may be. */
export function join(project, name) {
  const p = projectName(project), n = String(name ?? '').trim();
  return (p ? `[${p}] ${n}` : n).slice(0, TITLE_MAX);
}

/** The projects a list of notes uses, A to Z. */
export const projectsOf = (notes) => [...new Set(notes.map((n) => split(n.title).project).filter(Boolean))].sort((a, b) => a.localeCompare(b));

// The project new entries are saved into, kept per browser. Not kept (private window, the terminal): no project.
const KEY = 'wb-nb-project';
export const currentProject = () => { try { return projectName(localStorage.getItem(KEY)); } catch { return null; } };
export const setCurrentProject = (p) => { try { localStorage.setItem(KEY, projectName(p) || ''); } catch { /* not kept: fine */ } };
