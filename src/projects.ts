export const SHARED_PROJECT = 'shared';
export const PROJECT_CATALOG_KEY = 'sb:projects:v1';
export const PROJECT_TOMBSTONE_PREFIX = 'sb:project-deleted:';
export type Project = { id: string; name: string; pinned: boolean; archived: boolean; editedAt: number | null };
export type ProjectCatalog = { version: 1; active: string; projects: Project[] };
type StorageIO = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type ProjectAction =
  | { kind: 'new'; id: string; name: string; at: number }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'edit'; id: string; at: number }
  | { kind: 'select' | 'pin' | 'archive' | 'restore' | 'delete'; id: string };

const validId = (id: unknown): id is string => typeof id === 'string' && (id === SHARED_PROJECT || /^p-[0-9a-f]{24}$/.test(id));
const validTime = (at: unknown): at is number => typeof at === 'number' && Number.isSafeInteger(at) && at > 0 && at <= 8_640_000_000_000_000;
const cleanName = (name: string) => name.trim().replace(/\s+/g, ' ').slice(0, 80);
const shared = (): Project => ({ id: SHARED_PROJECT, name: 'Shared workspace', pinned: false, archived: false, editedAt: null });

export function loadProjectCatalog(storage: Pick<Storage, 'getItem'>): ProjectCatalog {
  const base: ProjectCatalog = { version: 1, active: SHARED_PROJECT, projects: [shared()] };
  try {
    const raw = JSON.parse(storage.getItem(PROJECT_CATALOG_KEY) ?? 'null');
    if (raw?.version !== 1 || !Array.isArray(raw.projects)) return base;
    const entries = new Map<string, Project>();
    for (const p of raw.projects) {
      if (!validId(p?.id) || (p.id !== SHARED_PROJECT && storage.getItem(PROJECT_TOMBSTONE_PREFIX + p.id) === '1') || entries.has(p.id) || typeof p.name !== 'string' || !cleanName(p.name)) continue;
      entries.set(p.id, { id: p.id, name: cleanName(p.name), pinned: p.pinned === true,
        archived: p.id !== SHARED_PROJECT && p.archived === true, editedAt: validTime(p.editedAt) ? p.editedAt : null });
    }
    const projects = [entries.get(SHARED_PROJECT) ?? shared(), ...[...entries.values()].filter(p => p.id !== SHARED_PROJECT)];
    return { version: 1, active: projects.some(p => p.id === raw.active && !p.archived) ? raw.active : SHARED_PROJECT, projects };
  } catch { return base; }
}

export function changeProjects(catalog: ProjectCatalog, action: ProjectAction): ProjectCatalog {
  const match = catalog.projects.find(p => p.id === action.id);
  if (action.kind === 'new') {
    const name = cleanName(action.name);
    if (!name || !validId(action.id) || action.id === SHARED_PROJECT || match || !validTime(action.at)) return catalog;
    return { ...catalog, active: action.id, projects: [...catalog.projects,
      { id: action.id, name, pinned: false, archived: false, editedAt: action.at }] };
  }
  if (!match) return catalog;
  if (action.kind === 'select') return match.archived || catalog.active === match.id ? catalog : { ...catalog, active: match.id };
  if (action.kind === 'delete' || action.kind === 'archive') {
    if (match.id === SHARED_PROJECT || (action.kind === 'archive' && match.archived)) return catalog;
    return { ...catalog, active: catalog.active === match.id ? SHARED_PROJECT : catalog.active,
      projects: action.kind === 'delete' ? catalog.projects.filter(p => p !== match)
        : catalog.projects.map(p => p === match ? { ...p, archived: true } : p) };
  }
  let next = match;
  if (action.kind === 'rename' && cleanName(action.name)) next = { ...match, name: cleanName(action.name) };
  if (action.kind === 'pin' && !match.archived) next = { ...match, pinned: !match.pinned };
  if (action.kind === 'restore' && match.archived) next = { ...match, archived: false };
  if (action.kind === 'edit' && !match.archived && validTime(action.at) && (match.editedAt ?? 0) < action.at) next = { ...match, editedAt: action.at };
  return next === match ? catalog : { ...catalog, projects: catalog.projects.map(p => p === match ? next : p) };
}

export function newProjectId() {
  return 'p-' + Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, '0')).join('');
}

const boardKeys = ['styleboard:moodboard', 'styleboard:styleboard', 'sb:canvas:moodboard', 'sb:canvas:styleboard'];
export function projectStorageKey(id: string, key: string) {
  if (!validId(id) || !boardKeys.includes(key)) throw new Error('Unrecognized workspace storage key');
  return id === SHARED_PROJECT ? key : 'sb:project:' + id + ':' + key;
}

export function saveProjectValue(storage: StorageIO, id: string, key: string, value: string): boolean {
  try {
    if (id !== SHARED_PROJECT && !loadProjectCatalog(storage).projects.some(p => p.id === id && !p.archived)) return false;
    const storageKey = projectStorageKey(id, key);
    storage.setItem(storageKey, value);
    if (id !== SHARED_PROJECT && storage.getItem(PROJECT_TOMBSTONE_PREFIX + id) === '1') {
      storage.removeItem(storageKey);
      return false;
    }
    return true;
  } catch { return false; }
}

export function recordProjectAction(storage: StorageIO, action: ProjectAction) {
  const prior = loadProjectCatalog(storage);
  if (action.kind === 'new' && storage.getItem(PROJECT_TOMBSTONE_PREFIX + action.id)) return { catalog: prior, removed: false };
  const next = changeProjects(prior, action);
  if (next === prior) return { catalog: prior, removed: false };
  const deleting = action.kind === 'delete' && action.id !== SHARED_PROJECT;
  // A separate tombstone survives an outdated catalog update from a different tab.
  if (deleting) storage.setItem(PROJECT_TOMBSTONE_PREFIX + action.id, '1');
  storage.setItem(PROJECT_CATALOG_KEY, JSON.stringify(next));
  let removed = false;
  if (deleting) {
    for (const key of boardKeys) storage.removeItem(projectStorageKey(action.id, key));
    removed = true;
  }
  return { catalog: next, removed };
}

export function sortProjects(projects: Project[]) {
  return [...projects].sort((a, b) => (b.editedAt ?? 0) - (a.editedAt ?? 0) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
