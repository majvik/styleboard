import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Glass } from 'glisse';
import { Archive, ArrowRight, ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus,
  Eye, EyeOff, Link, MoreHorizontal, Pencil, Pin, RotateCcw, Search, Settings, SquarePen, Trash2, X } from 'lucide-react';
import { SHARED_PROJECT, recentWorkspaces, type Project, type ProjectCatalog, type Workspace } from './projects';
import './project-panel.css';

type WorkspaceAction = 'open' | 'rename-workspace' | 'pin-workspace' | 'archive-workspace' | 'restore-workspace' | 'delete-workspace';
type FolderAction = 'share-project' | 'rename-project' | 'pin-project' | 'archive-project-workspaces' | 'remove-project';
export type ProjectCommand = { kind: 'new-project' }
  | { kind: 'new-workspace'; projectId: string | null }
  | { kind: WorkspaceAction | 'share-workspace' | 'stop-sharing-workspace'; id: string }
  | { kind: 'move-workspace'; id: string; projectId: string | null }
  | { kind: FolderAction; id: string };
type OpenMenu = { row: string; id: string; kind: 'project' | 'workspace'; anchor: HTMLButtonElement; moving?: boolean };
/** Provided by the owner/controller after checking the share status on the service. */
export type WorkspaceSharing = { state: 'active'; expiresAt: number } | { state: 'inactive' | 'checking' };

const recentKey = 'sb:projects:recent-collapsed';
let rememberedFolders: Record<string, boolean> = {};
const olderTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const fullTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
function shortTime(stamp: number) {
  const minutes = Math.max(0, Math.floor((Date.now() - stamp) / 60000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return minutes + 'm';
  if (minutes < 24 * 60) return Math.floor(minutes / 60) + 'h';
  if (minutes < 7 * 24 * 60) return Math.floor(minutes / (24 * 60)) + 'd';
  if (minutes < 30 * 24 * 60) return Math.floor(minutes / (7 * 24 * 60)) + 'w';
  return olderTime.format(stamp);
}
const byEdit = (a: Workspace, b: Workspace) => (b.editedAt ?? 0) - (a.editedAt ?? 0) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

export function ProjectPanel({ catalog, onCommand, onClose, canCommand, workspaceSharing }: {
  catalog: ProjectCatalog; onCommand: (command: ProjectCommand) => void; onClose: () => void;
  canCommand?: (command: ProjectCommand) => boolean;
  workspaceSharing?: Readonly<Record<string, WorkspaceSharing | undefined>>;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [recentCollapsed, setRecentCollapsed] = useState(() => {
    try { return localStorage.getItem(recentKey) === '1'; } catch { return false; }
  });
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [folders, setFolders] = useState<Record<string, boolean>>(() => rememberedFolders);
  const [projectsExpanded, setProjectsExpanded] = useState(true);
  const [clock, setClock] = useState(() => Date.now());
  // Repaint only on expiry; no polling here. The data owner refreshes server state.
  useEffect(() => {
    const now = Date.now();
    const next = Math.min(Infinity, ...Object.values(workspaceSharing ?? {}).flatMap(status =>
      status?.state === 'active' && Number.isFinite(status.expiresAt) && status.expiresAt > now ? [status.expiresAt] : []));
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => setClock(Date.now()), Math.min(2_147_483_647, next - now + 5));
    return () => window.clearTimeout(timer);
  }, [clock, workspaceSharing]);
  const active = catalog.workspaces.find(w => w.id === catalog.active);
  const all = [...catalog.workspaces].sort(byEdit);
  const query = searchText.trim().toLocaleLowerCase();
  const matches = (name: string) => !query || name.toLocaleLowerCase().includes(query);
  const matchesWorkspace = (w: Workspace) => matches(w.name) || catalog.projects.some(p => p.id === w.projectId && matches(p.name));
  const live = all.filter(w => !w.archived);
  const anywhere = live.filter(w => w.projectId === null && matchesWorkspace(w));
  const archived = all.filter(w => w.archived && matchesWorkspace(w));
  const recent = recentWorkspaces(live, matchesWorkspace);
  const pinned = live.filter(w => w.pinned && matchesWorkspace(w));
  const projects = [...catalog.projects].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const pinnedProjects = projects.filter(p => p.pinned && (matches(p.name) || live.some(w => w.projectId === p.id && matches(w.name))));
  const projectMatches = new Map<string, Workspace[]>();
  for (const w of live) if (w.projectId !== null && matchesWorkspace(w)) {
    const group = projectMatches.get(w.projectId) ?? [];
    if (!projectMatches.has(w.projectId)) projectMatches.set(w.projectId, group);
    group.push(w);
  }
  const shownProjects = projects.filter(p => matches(p.name) || live.some(w => w.projectId === p.id && matches(w.name)));

  useEffect(() => { if (searchOpen) searchInput.current?.focus(); }, [searchOpen]);
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    const activeRow = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('[data-workspace-id]') ?? [])
      .find(button => button.getAttribute('aria-current') === 'true' && button.offsetParent !== null);
    (activeRow ?? panel.current?.querySelector<HTMLButtonElement>('.sb-project-primary button'))?.focus({ preventScroll: true });
  }, []);
  const setFolder = (id: string, open: boolean) => {
    rememberedFolders = Object.fromEntries(catalog.projects.filter(p => p.id in folders)
      .map(p => [p.id, folders[p.id]]));
    rememberedFolders[id] = open;
    setFolders(rememberedFolders);
  };
  useEffect(() => {
    if (!menu) return;
    popup.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !popup.current?.contains(e.target) && !menu.anchor.contains(e.target)) setMenu(null);
    };
    const close = () => setMenu(null);
    document.addEventListener('pointerdown', outside, { passive: true });
    panel.current?.addEventListener('scroll', close, { passive: true });
    window.addEventListener('resize', close);
    const aside = panel.current;
    return () => {
      document.removeEventListener('pointerdown', outside);
      aside?.removeEventListener('scroll', close);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  const dismissMenu = () => {
    if (!menu) return;
    setMenu(null);
    menu.anchor.focus({ preventScroll: true });
  };
  const allows = (command: ProjectCommand) => canCommand?.(command)
    ?? (command.kind !== 'share-workspace' && command.kind !== 'stop-sharing-workspace');
  const act = (command: ProjectCommand) => {
    if (!allows(command)) return;
    dismissMenu(); onCommand(command);
  };
  const trigger = (e: MouseEvent<HTMLButtonElement>, row: string, id: string, kind: OpenMenu['kind']) => {
    if (menu?.row === row) dismissMenu(); else setMenu({ row, id, kind, anchor: e.currentTarget });
  };
  const iconButton = (label: string, icon: ReactNode, click: () => void) =>
    <button className="sb-project-icon" type="button" aria-label={label} data-tooltip={label} onClick={click}>{icon}</button>;
  const commandIcon = (command: ProjectCommand, label: string, icon: ReactNode) =>
    allows(command) ? iconButton(label, icon, () => act(command)) : null;
  const workspaceMoveTargets = (w: Workspace) => [
    ...projects.filter(p => p.id !== w.projectId).map(p => ({ id: p.id, name: p.name })),
    ...(w.projectId === null ? [] : [{ id: null, name: 'No project' }]),
  ].filter(p => allows({ kind: 'move-workspace', id: w.id, projectId: p.id }));
  const isShared = (w: Workspace) => {
    const status = workspaceSharing?.[w.id];
    return status?.state === 'active' && Number.isFinite(status.expiresAt) && status.expiresAt > Math.max(Date.now(), clock);
  };
  const shareCommand = (w: Workspace): ProjectCommand | null => {
    const status = workspaceSharing?.[w.id];
    if (!status || status.state === 'checking' || w.archived) return null;
    const command = { kind: isShared(w) ? 'stop-sharing-workspace' : 'share-workspace', id: w.id } as const;
    return allows(command) ? command : null;
  };
  const workspaceHasMenu = (w: Workspace) => !!shareCommand(w)
    || allows({ kind: 'rename-workspace', id: w.id })
    || (!w.archived && allows({ kind: 'pin-workspace', id: w.id }))
    || workspaceMoveTargets(w).length > 0
    || (w.id !== SHARED_PROJECT && (allows({ kind: w.archived ? 'restore-workspace' : 'archive-workspace', id: w.id })
      || allows({ kind: 'delete-workspace', id: w.id })));

  function row(w: Workspace, group: string) {
    const key = group + ':' + w.id;
    const stamp = typeof w.editedAt === 'number' && Number.isFinite(w.editedAt) && w.editedAt > 0 ? new Date(w.editedAt) : null;
    const stampLabel = stamp && Number.isFinite(stamp.valueOf()) ? 'Edited ' + fullTime.format(stamp) : undefined;
    const selected = catalog.active === w.id && group !== 'pinned' && group !== 'recent';
    const shared = isShared(w);
    const workspaceLabel = (w.archived ? 'Restore ' + w.name : w.name) + (shared ? ', actively shared' : '');
    const pick = { kind: w.archived ? 'restore-workspace' : 'open', id: w.id } as const;
    const showMenu = workspaceHasMenu(w);
    const showActions = (anchor: HTMLButtonElement) => { if (showMenu) setMenu({ row: key, id: w.id, kind: 'workspace', anchor }); };
    return <li className="sb-project-row sb-project-thread" key={key} data-group={group} data-active={selected || undefined}
      data-menu-open={menu?.row === key || undefined}
      onContextMenu={e => {
        const anchor = e.currentTarget.querySelector<HTMLButtonElement>('.sb-project-workspace-more');
        if (anchor && showMenu) { e.preventDefault(); showActions(anchor); }
      }}>
      <button type="button" className="sb-project-pick sb-project-workspace-pick" aria-label={workspaceLabel} data-workspace-id={w.id}
        aria-current={selected ? 'true' : undefined} disabled={!allows(pick)}
        onKeyDown={e => {
          if (showMenu && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
            e.preventDefault(); e.stopPropagation(); showActions(e.currentTarget);
          }
        }}
        onClick={() => act(pick)}>
        {shared && <span className="sb-project-share-mark" aria-hidden="true" data-tooltip="Actively shared"><Eye size={15} /></span>}
        <span>{w.name}</span>
      </button>
      {stampLabel && stamp && <time dateTime={stamp.toISOString()} data-tooltip={stampLabel} aria-label={stampLabel}>{shortTime(stamp.valueOf())}</time>}
      <div className="sb-project-thread-actions sb-project-row-action">
        {showMenu && <button className="sb-project-icon sb-project-workspace-more" type="button" aria-label={'Actions for ' + w.name}
          data-tooltip="Workspace actions" aria-expanded={menu?.row === key}
          aria-controls={menu?.row === key ? 'sb-project-action-popup' : undefined}
          onClick={e => trigger(e, key, w.id, 'workspace')}><MoreHorizontal size={14} /></button>}
        {!w.archived && commandIcon({ kind: 'pin-workspace', id: w.id },
          w.pinned ? 'Unpin workspace' : 'Pin workspace', <Pin size={14} />)}
        {w.id !== SHARED_PROJECT && (w.archived
          ? commandIcon({ kind: 'restore-workspace', id: w.id }, 'Restore workspace', <RotateCcw size={14} />)
          : commandIcon({ kind: 'archive-workspace', id: w.id }, 'Archive workspace', <Archive size={14} />))}
      </div>
    </li>;
  }

  function folder(p: Project, shortcut = false) {
    const key = (shortcut ? 'shortcut:' : 'project:') + p.id;
    const children = projectMatches.get(p.id) ?? [];
    const expanded = !!query || (folders[p.id] ?? active?.projectId === p.id);
    const folderMenu = (['pin-project', 'share-project', 'rename-project'] as const)
      .some(kind => allows({ kind, id: p.id }));
    return <li className="sb-project-folder" key={key}>
      <div className="sb-project-row" data-menu-open={menu?.row === key || undefined}>
        <button type="button" className="sb-project-pick" aria-expanded={shortcut ? undefined : expanded}
          aria-controls={shortcut ? undefined : 'sb-project-children-' + p.id}
          onClick={() => {
            if (shortcut) {
              setProjectsExpanded(true);
              setFolder(p.id, true);
              requestAnimationFrame(() => {
                document.getElementById('sb-project-folder-' + p.id)?.focus();
              });
            } else setFolder(p.id, !expanded);
          }} id={shortcut ? undefined : 'sb-project-folder-' + p.id}>
          {expanded || shortcut ? <FolderOpen size={15} /> : <Folder size={15} />}
          <span>{p.name}</span>
        </button>
        {shortcut && <div className="sb-project-folder-actions sb-project-row-action">
          {commandIcon({ kind: 'pin-project', id: p.id }, 'Unpin project', <Pin size={14} />)}
        </div>}
        {!shortcut && <div className="sb-project-folder-actions sb-project-row-action">
          {folderMenu && <button type="button" className="sb-project-icon" aria-label={'Actions for project ' + p.name}
            data-tooltip="Project actions" aria-expanded={menu?.row === key}
            aria-controls={menu?.row === key ? 'sb-project-action-popup' : undefined}
            onClick={e => trigger(e, key, p.id, 'project')}><MoreHorizontal size={14} /></button>}
          {commandIcon({ kind: 'new-workspace', projectId: p.id }, 'New workspace in ' + p.name, <SquarePen size={14} />)}
        </div>}
      </div>
      {!shortcut && <ul id={'sb-project-children-' + p.id} className="sb-project-children" hidden={!expanded}>
        {children.map(w => row(w, 'project'))}
      </ul>}
    </li>;
  }

  const menuWorkspace = menu?.kind === 'workspace' ? all.find(w => w.id === menu.id) : undefined;
  const menuProject = menu?.kind === 'project' ? projects.find(p => p.id === menu.id) : undefined;
  const menuItem = (label: string, icon: ReactNode, click: () => void, danger = false) =>
    <button type="button" data-danger={danger || undefined} onClick={click}>{icon}<span>{label}</span></button>;
  const commandItem = (command: ProjectCommand, label: string, icon: ReactNode, danger = false) =>
    allows(command) ? menuItem(label, icon, () => act(command), danger) : null;

  function actionMenu() {
    if (!menu || (!menuWorkspace && !menuProject)) return null;
    const box = menu.anchor.getBoundingClientRect();
    const workspaceCount = menuProject ? live.filter(w => w.projectId === menuProject.id).length : 0;
    const sharing = menuWorkspace ? shareCommand(menuWorkspace) : null;
    const moveTo = menuWorkspace ? workspaceMoveTargets(menuWorkspace) : [];
    const width = Math.min(menuProject ? 338 : 216, window.innerWidth - 16);
    const beside = menuProject && (panel.current?.getBoundingClientRect().right ?? box.right) - 18 + width <= window.innerWidth - 8;
    const below = window.innerHeight - box.bottom - 12;
    const above = box.top - 12;
    const upwards = !beside && below < 204 && above > below;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8,
      beside ? (panel.current?.getBoundingClientRect().right ?? box.right) - 18 : box.right - width));
    return createPortal(<Glass variant="regular" id="sb-project-action-popup" ref={popup} className="sb-project-action-popup" data-theme="dark" data-glisse-refraction="off"
      data-type={menuProject ? 'project' : 'workspace'} role="group"
      aria-label={menu.moving ? 'Move to project' : 'Actions for ' + (menuWorkspace ?? menuProject)?.name}
      style={{ left, width, maxHeight: Math.max(42, beside ? window.innerHeight - box.top - 8 : upwards ? above : below),
        ...(beside ? { top: box.top } : upwards ? { bottom: window.innerHeight - box.top + 4 } : { top: box.bottom + 4 }) }}
      onKeyDown={e => {
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault(); e.stopPropagation();
          if (e.key === 'Escape') { dismissMenu(); return; }
          const controls = Array.from(panel.current?.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
            'button:not(:disabled), input:not(:disabled)') ?? [])
            .filter(control => !control.closest('[hidden]'));
          const next = controls[controls.indexOf(menu.anchor) + (e.shiftKey ? -1 : 1)];
          if (next) { setMenu(null); next.focus({ preventScroll: true }); }
          else dismissMenu();
          return;
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault(); e.stopPropagation();
        const buttons = Array.from(e.currentTarget.querySelectorAll('button:not(:disabled)')) as HTMLButtonElement[];
        const here = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (buttons.length) buttons[(here + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
      }}
      onBlur={e => {
        if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget) && !menu.anchor.contains(e.relatedTarget)) setMenu(null);
      }}>
      {menuWorkspace && (menu.moving ? <>
        {menuItem('Back', <ChevronRight size={14} className="sb-project-back" />, () => setMenu({ ...menu, moving: false }))}
        {moveTo.map(p => <button key={p.id ?? 'unfiled'} type="button"
          onClick={() => act({ kind: 'move-workspace', id: menuWorkspace.id, projectId: p.id })}>
          <Folder size={14} /><span>{p.name}</span></button>)}
      </> : <>
        {sharing && (sharing.kind === 'stop-sharing-workspace'
          ? commandItem(sharing, 'Stop sharing', <EyeOff size={14} />, true)
          : commandItem(sharing, 'Share workspace', <Link size={14} />))}
        {commandItem({ kind: 'rename-workspace', id: menuWorkspace.id }, 'Rename', <Pencil size={14} />)}
        {!menuWorkspace.archived && commandItem({ kind: 'pin-workspace', id: menuWorkspace.id },
          menuWorkspace.pinned ? 'Unpin' : 'Pin', <Pin size={14} />)}
        {moveTo.length > 0 && menuItem('Move to project', <ArrowRight size={14} />, () => setMenu({ ...menu, moving: true }))}
        {menuWorkspace.id !== SHARED_PROJECT && <>
          {menuWorkspace.archived
            ? commandItem({ kind: 'restore-workspace', id: menuWorkspace.id }, 'Restore', <RotateCcw size={14} />)
            : commandItem({ kind: 'archive-workspace', id: menuWorkspace.id }, 'Archive', <Archive size={14} />)}
          {commandItem({ kind: 'delete-workspace', id: menuWorkspace.id }, 'Delete permanently', <Trash2 size={14} />, true)}
        </>}
      </>)}
      {menuProject && <>
        <div className="sb-project-card-title"><FolderOpen size={15} /><strong>{menuProject.name}</strong>
          {commandIcon({ kind: 'pin-project', id: menuProject.id },
            menuProject.pinned ? 'Unpin project' : 'Pin project', <Pin size={14} />)}</div>
        <div className="sb-project-card-count"><span className="sb-project-card-thread" aria-hidden="true" />
          {workspaceCount} {workspaceCount === 1 ? 'workspace' : 'workspaces'}</div>
        <div className="sb-project-card-divider" />
        {commandItem({ kind: 'share-project', id: menuProject.id }, 'Copy project link', <Link size={15} />)}
        {commandItem({ kind: 'rename-project', id: menuProject.id }, 'Edit project', <Settings size={15} />)}
      </>}
    </Glass>, document.body);
  }

  return <Glass ref={panel} variant="regular" id="sb-projects-panel" className="sb-project-panel" role="complementary" aria-label="Projects and workspaces" data-glisse-refraction="off"
    onKeyDown={e => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (menu) dismissMenu();
      else if (searchOpen) { setSearchText(''); setSearchOpen(false); searchButton.current?.focus(); }
      else onClose();
    }}>
    <div className="sb-project-brand">
      <span>Styleboard</span>
      <button type="button" className="sb-project-icon" aria-label="Search" data-tooltip="Search"
        aria-expanded={searchOpen} aria-controls="sb-project-search" ref={searchButton}
        onClick={() => { setSearchOpen(open => !open); if (searchOpen) setSearchText(''); }}><Search size={15} /></button>
    </div>
    <div className="sb-project-primary">
      {allows({ kind: 'new-workspace', projectId: null }) &&
        <button type="button" onClick={() => act({ kind: 'new-workspace', projectId: null })}><SquarePen size={15} /> New workspace</button>}
      <div className="sb-project-search" data-sb-field="" id="sb-project-search" hidden={!searchOpen}>
        <Search size={14} aria-hidden="true" />
        <input ref={searchInput} type="search" aria-label="Search projects and workspaces" placeholder="Search projects and workspaces"
          value={searchText} onChange={e => setSearchText(e.target.value)} />
        {!!searchText && iconButton('Clear search', <X size={14} />, () => { setSearchText(''); searchInput.current?.focus(); })}
      </div>
    </div>
    <section aria-label="Recent">
      <div className="sb-project-heading"><h2>
        <button type="button" className="sb-project-heading-toggle" aria-expanded={!recentCollapsed || !!query}
          aria-controls="sb-project-recent-list" onClick={() => {
            const next = !recentCollapsed;
            setRecentCollapsed(next);
            try { localStorage.setItem(recentKey, next ? '1' : '0'); } catch { /* Optional display preference. */ }
          }}>
          Recent {!recentCollapsed || query ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
      </h2></div>
      <ul id="sb-project-recent-list" hidden={recentCollapsed && !query}>{recent.map(w => row(w, 'recent'))}</ul>
    </section>
    {(pinned.length > 0 || pinnedProjects.length > 0) && <section aria-label="Pinned"><h2>Pinned</h2>
      <ul>{pinnedProjects.map(p => folder(p, true))}{pinned.map(w => row(w, 'pinned'))}</ul>
    </section>}
    <section aria-label="Projects">
      <div className="sb-project-heading">
        <h2><button className="sb-project-heading-toggle" type="button" aria-expanded={projectsExpanded || !!query}
          aria-controls="sb-project-folder-list" onClick={() => setProjectsExpanded(open => !open)}>
          Projects {projectsExpanded || query ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button></h2>
        {commandIcon({ kind: 'new-project' }, 'New project', <FolderPlus size={15} />)}
      </div>
      <ul id="sb-project-folder-list" hidden={!projectsExpanded && !query}>{shownProjects.map(p => folder(p))}</ul>
    </section>
    <section aria-label="Workspaces">
      <div className="sb-project-heading"><h2>Workspaces</h2>{commandIcon({ kind: 'new-workspace', projectId: null },
        'New workspace', <SquarePen size={14} />)}</div>
      <ul>{anywhere.map(w => row(w, 'unfiled'))}</ul>
      {anywhere.length === 0 && !query && <p className="sb-project-empty">No workspaces</p>}
    </section>
    {archived.length > 0 && <section aria-label="Archived workspaces">
      <button type="button" className="sb-project-archive" aria-expanded={archiveOpen || !!query}
        onClick={() => setArchiveOpen(open => !open)}>{archiveOpen || query ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Archive</button>
      {(archiveOpen || query) && <ul>{archived.map(w => row(w, 'archive'))}</ul>}
    </section>}
    {!!query && shownProjects.length === 0 && anywhere.length === 0 && archived.length === 0 && <p className="sb-project-empty" role="status">No results</p>}
    {actionMenu()}
  </Glass>;
}
