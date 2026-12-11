export const SHARED_PROJECT = 'shared'; // Stable ID of the original shared workspace.
export const LEGACY_PROJECT_CATALOG_KEY = 'sb:projects:v1';
export const PROJECT_CATALOG_KEY = 'sb:projects:v2';
export const PROJECT_TOMBSTONE_PREFIX = 'sb:project-deleted:';
export type Project = { id: string; name: string; pinned: boolean };
export type Workspace = { id: string; projectId: string | null; name: string; pinned: boolean; archived: boolean; editedAt: number | null; openedAt?: number };
export type ProjectCatalog = { version: 2; active: string; projects: Project[]; workspaces: Workspace[] };
type StorageIO = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type ProjectAction =
  | { kind: 'new-project' | 'rename-project'; id: string; name: string }
  | { kind: 'pin-project' | 'remove-project' | 'archive-project-workspaces'; id: string }
  | { kind: 'new-workspace'; id: string; projectId: string | null; name: string; at: number }
  | { kind: 'move-workspace'; id: string; projectId: string | null }
  | { kind: 'rename-workspace'; id: string; name: string }
  | { kind: 'edit'; id: string; at: number }
  | { kind: 'select'; id: string; at?: number }
  | { kind: 'pin-workspace' | 'archive-workspace' | 'restore-workspace' | 'delete-workspace'; id: string };

const validId = (id: unknown): id is string => typeof id === 'string' && (id === SHARED_PROJECT || /^p-[0-9a-f]{24}$/.test(id));
const validFolderId = (id: unknown): id is string => typeof id === 'string' && /^f-(?:shared|(?:p-)?[0-9a-f]{24})$/.test(id);
const validTime = (at: unknown): at is number => typeof at === 'number' && Number.isSafeInteger(at) && at > 0 && at <= 8_640_000_000_000_000;
const cleanName = (name: unknown) => typeof name === 'string' ? name.trim().replace(/\s+/g, ' ').slice(0, 80) : '';
const sharedFolder = (): Project => ({ id: 'f-shared', name: 'Styleboard', pinned: false });
const shared = (projectId: string | null = 'f-shared'): Workspace => ({ id: SHARED_PROJECT, projectId, name: 'Shared workspace', pinned: false, archived: false, editedAt: null });

export const RECENT_WORKSPACE_LIMIT = 6;
export const workspaceActivity = (w: Workspace) => Math.max(w.openedAt ?? 0, w.editedAt ?? 0);

export function recentWorkspaces(workspaces: readonly Workspace[], matches: (workspace: Workspace) => boolean = () => true) {
  const seen = new Set<string>();
  return workspaces.filter(w => !w.archived && workspaceActivity(w) > 0 && matches(w))
    .sort((a, b) => workspaceActivity(b) - workspaceActivity(a) || a.id.localeCompare(b.id))
    .filter(w => { if (seen.has(w.id)) return false; seen.add(w.id); return true; })
    .slice(0, RECENT_WORKSPACE_LIMIT);
}

export function hasOpenWorkspace(catalog: ProjectCatalog, id: string) {
  return catalog.workspaces.some(w => w.id === id && !w.archived);
}

export function loadProjectCatalog(storage: Pick<Storage, 'getItem'>): ProjectCatalog {
  const base: ProjectCatalog = { version: 2, active: SHARED_PROJECT, projects: [sharedFolder()], workspaces: [shared()] };
  const read = (key: string) => {
    try { return JSON.parse(storage.getItem(key) ?? 'null'); } catch { return null; }
  };
  const deleted = (id: string) => id !== SHARED_PROJECT && storage.getItem(PROJECT_TOMBSTONE_PREFIX + id) === '1';
  const finish = (active: unknown, projects: Map<string, Project>, workspaces: Map<string, Workspace>): ProjectCatalog => {
    if (!workspaces.has(SHARED_PROJECT)) workspaces.set(SHARED_PROJECT, shared(projects.has('f-shared') ? 'f-shared' : null));
    const selected = typeof active === 'string' && workspaces.has(active) && !workspaces.get(active)!.archived ? active : SHARED_PROJECT;
    return { version: 2, active: selected, projects: [...projects.values()], workspaces: [...workspaces.values()] };
  };
  try {
    const raw = read(PROJECT_CATALOG_KEY);
    const projects = new Map<string, Project>();
    const workspaces = new Map<string, Workspace>();
    if (raw?.version === 2 && Array.isArray(raw.projects) && Array.isArray(raw.workspaces)) {
      for (const p of raw.projects) {
        const name = cleanName(p?.name);
        if (validFolderId(p?.id) && name && !projects.has(p.id)) projects.set(p.id, { id: p.id, name, pinned: p.pinned === true });
      }
      for (const w of raw.workspaces) {
        const name = cleanName(w?.name);
        if (!validId(w?.id) || !name || deleted(w.id) || workspaces.has(w.id)) continue;
        workspaces.set(w.id, { id: w.id, projectId: projects.has(w.projectId) ? w.projectId : null, name,
          pinned: w.pinned === true, archived: w.id !== SHARED_PROJECT && w.archived === true,
          editedAt: validTime(w.editedAt) ? w.editedAt : null,
          ...(validTime(w.openedAt) ? { openedAt: w.openedAt } : {}) });
      }
      return finish(raw.active, projects, workspaces);
    }
    const legacy = read(LEGACY_PROJECT_CATALOG_KEY);
    if (legacy?.version !== 1 || !Array.isArray(legacy.projects)) return base;
    projects.set('f-shared', sharedFolder());
    for (const p of legacy.projects) {
      const name = cleanName(p?.name);
      if (!validId(p?.id) || !name || deleted(p.id) || workspaces.has(p.id)) continue;
      const isShared = p.id === SHARED_PROJECT, projectId = 'f-' + p.id;
      // Preserve each v1 workspace's ID and storage path; only organization changes.
      projects.set(projectId, { id: projectId, name: isShared && name === 'Shared workspace' ? 'Styleboard' : name, pinned: p.pinned === true });
      workspaces.set(p.id, { id: p.id, projectId, name,
        pinned: false, archived: !isShared && p.archived === true,
        editedAt: validTime(p.editedAt) ? p.editedAt : null });
    }
    return finish(legacy.active, projects, workspaces);
  } catch { return base; }
}

export function changeProjects(catalog: ProjectCatalog, action: ProjectAction): ProjectCatalog {
  const folder = catalog.projects.find(p => p.id === action.id);
  if (action.kind === 'new-project') {
    const name = cleanName(action.name);
    if (!name || !validFolderId(action.id) || folder) return catalog;
    return { ...catalog, projects: [...catalog.projects, { id: action.id, name, pinned: false }] };
  }
  if (action.kind === 'rename-project' || action.kind === 'pin-project') {
    if (!folder) return catalog;
    const name = action.kind === 'rename-project' ? cleanName(action.name) : folder.name;
    if (!name || (action.kind === 'rename-project' && folder.name === name)) return catalog;
    const pinned = action.kind === 'pin-project' ? !folder.pinned : folder.pinned;
    return { ...catalog, projects: catalog.projects.map(p => p === folder ? { ...p, name, pinned } : p) };
  }
  if (action.kind === 'remove-project') {
    if (!folder) return catalog;
    return { ...catalog, projects: catalog.projects.filter(p => p !== folder),
      workspaces: catalog.workspaces.map(w => w.projectId === folder.id ? { ...w, projectId: null } : w) };
  }
  if (action.kind === 'archive-project-workspaces') {
    if (!folder) return catalog;
    const workspaces = catalog.workspaces.map(w => w.projectId === folder.id && w.id !== SHARED_PROJECT && !w.archived ? { ...w, archived: true } : w);
    if (!workspaces.some((w, index) => w !== catalog.workspaces[index])) return catalog;
    return { ...catalog, workspaces,
      active: workspaces.some(w => w.id === catalog.active && !w.archived) ? catalog.active : SHARED_PROJECT };
  }
  const match = catalog.workspaces.find(w => w.id === action.id);
  if (action.kind === 'new-workspace') {
    const name = cleanName(action.name);
    if (!name || !validId(action.id) || action.id === SHARED_PROJECT || match || !validTime(action.at)
      || (action.projectId !== null && !catalog.projects.some(p => p.id === action.projectId))) return catalog;
    return { ...catalog, active: action.id, workspaces: [...catalog.workspaces,
      { id: action.id, projectId: action.projectId, name, pinned: false, archived: false, editedAt: action.at }] };
  }
  if (!match) return catalog;
  if (action.kind === 'select') {
    if (match.archived) return catalog;
    const at = action.at;
    if (validTime(at) && at > (match.openedAt ?? 0)) {
      return { ...catalog, active: match.id, workspaces: catalog.workspaces.map(w => w === match ? { ...w, openedAt: at } : w) };
    }
    return catalog.active === match.id ? catalog : { ...catalog, active: match.id };
  }
  if (action.kind === 'delete-workspace' || action.kind === 'archive-workspace') {
    if (match.id === SHARED_PROJECT || (action.kind === 'archive-workspace' && match.archived)) return catalog;
    return { ...catalog, active: catalog.active === match.id ? SHARED_PROJECT : catalog.active,
      workspaces: action.kind === 'delete-workspace' ? catalog.workspaces.filter(w => w !== match)
        : catalog.workspaces.map(w => w === match ? { ...w, archived: true } : w) };
  }
  let next = match;
  if (action.kind === 'rename-workspace' && cleanName(action.name) && cleanName(action.name) !== match.name) next = { ...match, name: cleanName(action.name) };
  if (action.kind === 'pin-workspace' && !match.archived) next = { ...match, pinned: !match.pinned };
  if (action.kind === 'move-workspace' && action.projectId !== match.projectId
    && (action.projectId === null || catalog.projects.some(p => p.id === action.projectId))) next = { ...match, projectId: action.projectId };
  if (action.kind === 'restore-workspace' && match.archived) next = { ...match, archived: false };
  if (action.kind === 'edit' && !match.archived && validTime(action.at) && (match.editedAt ?? 0) < action.at) next = { ...match, editedAt: action.at };
  return next === match ? catalog : { ...catalog, workspaces: catalog.workspaces.map(w => w === match ? next : w) };
}

const idSuffix = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, '0')).join('');
export const newProjectId = () => 'f-' + idSuffix();
export const newWorkspaceId = () => 'p-' + idSuffix();

export const WORKSPACE_VIEW_KEY = 'sb:workspace-view';
const boardKeys = ['styleboard:moodboard', 'styleboard:styleboard', 'sb:canvas:moodboard', 'sb:canvas:styleboard', WORKSPACE_VIEW_KEY];
export function projectStorageKey(id: string, key: string) {
  if (!validId(id) || !boardKeys.includes(key)) throw new Error('Unrecognized workspace storage key');
  return id === SHARED_PROJECT ? key : 'sb:project:' + id + ':' + key;
}

export type WorkspaceView = {
  board: 'moodboard' | 'styleboard';
  cameras: Partial<Record<'moodboard' | 'styleboard', { scale: number; tx: number; ty: number }>>;
};
export function loadWorkspaceView(storage: Pick<Storage, 'getItem'>, id: string): WorkspaceView {
  const empty: WorkspaceView = { board: 'moodboard', cameras: {} };
  try {
    const raw = JSON.parse(storage.getItem(projectStorageKey(id, WORKSPACE_VIEW_KEY)) ?? 'null');
    if (!raw || typeof raw !== 'object') return empty;
    const cameras: WorkspaceView['cameras'] = {};
    for (const board of ['moodboard', 'styleboard'] as const) {
      const c = raw.cameras?.[board];
      if (c && Number.isFinite(c.tx) && Number.isFinite(c.ty) && Number.isFinite(c.scale)
        && Math.abs(c.tx) <= 1e9 && Math.abs(c.ty) <= 1e9 && c.scale >= .00001 && c.scale <= 10) {
        cameras[board] = { scale: c.scale, tx: c.tx, ty: c.ty };
      }
    }
    return { board: raw.board === 'styleboard' ? 'styleboard' : 'moodboard', cameras };
  } catch { return empty; }
}

export function saveProjectValue(storage: StorageIO, id: string, key: string, value: string): boolean {
  try {
    if (id !== SHARED_PROJECT && !hasOpenWorkspace(loadProjectCatalog(storage), id)) return false;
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
  if (action.kind === 'new-workspace' && storage.getItem(PROJECT_TOMBSTONE_PREFIX + action.id)) return { catalog: prior, removed: false };
  const next = changeProjects(prior, action);
  if (next === prior) return { catalog: prior, removed: false };
  if (action.kind === 'delete-workspace' && action.id !== SHARED_PROJECT) {
    // Separate tombstone survives an outdated catalog update from a different tab.
    storage.setItem(PROJECT_TOMBSTONE_PREFIX + action.id, '1');
    for (const key of boardKeys) storage.removeItem(projectStorageKey(action.id, key));
    try { storage.setItem(PROJECT_CATALOG_KEY, JSON.stringify(next)); } catch { /* The tombstone remains authoritative. */ }
    return { catalog: next, removed: true };
  }
  storage.setItem(PROJECT_CATALOG_KEY, JSON.stringify(next));
  return { catalog: next, removed: false };
}
