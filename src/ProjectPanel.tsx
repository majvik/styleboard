import { useEffect, useRef, useState } from 'react';
import { Archive, ChevronDown, Folder, MoreHorizontal, Pencil, Pin, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { SHARED_PROJECT, sortProjects, type Project, type ProjectCatalog } from './projects';

export type ProjectCommand = 'create' | 'open' | 'rename' | 'pin' | 'archive' | 'restore' | 'delete';
const compactTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const fullTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function ProjectPanel({ catalog, onCommand, onClose }: {
  catalog: ProjectCatalog; onCommand: (command: ProjectCommand, project?: Project) => void; onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [menu, setMenu] = useState<string | null>(null);
  useEffect(() => {
    const listener = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target)) setMenu(null);
    };
    document.addEventListener('pointerdown', listener, { passive: true });
    return () => document.removeEventListener('pointerdown', listener);
  }, []);
  const groups = sortProjects(catalog.projects);
  const pinned = groups.filter(p => p.pinned && !p.archived);
  const normal = groups.filter(p => !p.pinned && !p.archived);
  const archived = groups.filter(p => p.archived);
  const rows = (items: Project[]) => items.map(p => {
    const active = catalog.active === p.id;
    const isShared = p.id === SHARED_PROJECT;
    const stamp = p.editedAt ? new Date(p.editedAt) : null;
    const act = (command: ProjectCommand) => { setMenu(null); onCommand(command, p); };
    return <li className="sb-project-row" key={p.id} data-active={active || undefined} data-menu-open={menu === p.id || undefined}>
      <button type="button" className="sb-project-pick" aria-current={active ? 'true' : undefined}
        onClick={() => act(p.archived ? 'restore' : 'open')}
        data-tooltip={stamp ? 'Edited ' + fullTime.format(stamp) : 'No recorded edit time'}>
        <Folder size={15} strokeWidth={1.4} aria-hidden="true" />
        <span className="sb-project-label"><span>{p.name}</span><small>{isShared ? 'Shared board' : p.archived ? 'Archived · Local' : 'On this device'}</small></span>
        {stamp && <time dateTime={stamp.toISOString()}>{compactTime.format(stamp)}</time>}
      </button>
      <button type="button" className="sb-project-more" aria-label={'Actions for ' + p.name}
        aria-expanded={menu === p.id} data-tooltip="Project actions"
        onClick={() => setMenu(value => value === p.id ? null : p.id)}><MoreHorizontal size={16} aria-hidden="true" /></button>
      {menu === p.id && <div className="sb-project-menu" role="group" aria-label="Project actions">
        <button type="button" onClick={() => act('rename')}><Pencil size={14} /> Rename</button>
        {!p.archived && <button type="button" onClick={() => act('pin')}><Pin size={14} /> {p.pinned ? 'Unpin' : 'Pin'}</button>}
        {!isShared && (p.archived
          ? <button type="button" onClick={() => act('restore')}><RotateCcw size={14} /> Restore</button>
          : <button type="button" onClick={() => act('archive')}><Archive size={14} /> Archive</button>)}
        {!isShared && <button type="button" data-danger onClick={() => act('delete')}><Trash2 size={14} /> Delete permanently</button>}
        {isShared && <small>The existing shared boards are protected.</small>}
      </div>}
    </li>;
  });
  return <aside ref={panel} id="sb-projects-panel" className="sb-project-panel" aria-label="Projects"
    onKeyDown={event => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      if (menu) setMenu(null); else onClose();
    }}>
    <div className="sb-project-heading"><h2>Projects</h2>
      <button type="button" aria-label="New project" data-tooltip="New project" onClick={() => onCommand('create')}><Plus size={17} /></button>
    </div>
    {pinned.length > 0 && <section aria-label="Pinned projects"><h3>Pinned</h3><ul>{rows(pinned)}</ul></section>}
    <section aria-label="Active projects"><h3>Projects</h3><ul>{rows(normal)}</ul></section>
    {archived.length > 0 && <details className="sb-project-archive"><summary>
      <ChevronDown size={14} aria-hidden="true" /> Archive <span>{archived.length}</span>
    </summary><ul>{rows(archived)}</ul></details>}
  </aside>;
}
