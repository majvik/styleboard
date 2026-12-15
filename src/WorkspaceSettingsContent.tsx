import type { ReactNode } from 'react';
import { Button } from 'glisse';
import { ChevronDown } from 'lucide-react';
import { OpenRouterSettings, SettingsActionLink } from './OpenRouterSettings';
import type { DesignStatus } from './styleboard-ai';
import './workspace-settings.css';

export type WorkspaceSettingsRole = 'owner' | 'local' | 'demo' | 'review';

export function workspaceSettingsRole(demo: boolean | undefined, hosted?: { readKey?: string }): WorkspaceSettingsRole {
  if (hosted?.readKey) return 'review';
  if (demo) return 'demo';
  return hosted ? 'owner' : 'local';
}

export function workspaceSettingsAllowsAi(role: WorkspaceSettingsRole) {
  return role === 'owner' || role === 'local';
}

type Design = {
  status: DesignStatus;
  checking?: boolean;
  busy: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
};
type Backup = {
  busy: boolean;
  onPrepare: () => void;
  onRestore?: () => void;
  fileInput?: ReactNode;
  ready?: { href: string; filename: string; onDownload?: () => void } | null;
};
type Props = { role: WorkspaceSettingsRole; design?: Design; backup: Backup; legacy?: ReactNode; lock?: { busy: boolean; onLock: () => void } };

const noAction = () => {};
const unavailableDesign: Design = {
  status: { state: 'unavailable' }, busy: false,
  onConnect: noAction, onDisconnect: noAction,
};

// The Glisse Modal keeps its own showModal/focus trap. Its named, non-tabbable
// heading is the autofocus target, not a disabled primary action's next link.
export function focusSettingsTitle(title: HTMLHeadingElement | null) {
  title?.setAttribute('autofocus', '');
}

export function WorkspaceSettingsContent({ role, design, backup, legacy, lock }: Props) {
  // A review credential is not an editor session and must never surface owner controls.
  if (role === 'review') return null;
  const restore = role !== 'owner' && !!backup.onRestore;
  return <div className="sb-workspace-settings">
    {workspaceSettingsAllowsAi(role)
      ? <OpenRouterSettings {...(design ?? unavailableDesign)} />
      : <section className="sb-workspace-settings-section" aria-label="OpenRouter account">
        <h2>OpenRouter</h2>
        <p>Design generation isn’t available in Demo. Approved media and links can still be downloaded as a ZIP.</p>
      </section>}
    <section className="sb-workspace-settings-section" aria-label="Board storage">
      <h2>Board storage</h2>
      <details className="sb-setup-details">
        <summary>Run your own Styleboard <ChevronDown size={16} aria-hidden="true" /></summary>
        <div className="sb-storage-guide">
          <p>Run locally in one browser without cloud credentials, or deploy with Netlify Functions, Cloudflare D1 and a private R2 bucket.</p>
          <p><a className="underline" href="/self-hosting.html" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Open the step-by-step setup guide ↗</a></p>
        </div>
      </details>
      <p>{role === 'owner' ? 'Edits stay in this browser’s draft until you click Save.' : 'Edits are stored in this browser.'}</p>
      <p>A project backup keeps both boards and available local originals. Private hosted cards keep their position without their files. External links may expire. Keep the ZIP private.</p>
      <div className="sb-workspace-settings-actions">
        <Button type="button" size="sm" disabled={backup.busy} loading={backup.busy} onClick={backup.onPrepare}>
          {backup.busy ? 'Preparing backup…' : 'Prepare full project backup'}
        </Button>
        {restore && <Button type="button" size="sm" disabled={backup.busy} onClick={backup.onRestore}>Restore project backup</Button>}
        {backup.ready && <SettingsActionLink href={backup.ready.href} download={backup.ready.filename}
          onClick={backup.ready.onDownload}>Download prepared ZIP</SettingsActionLink>}
      </div>
      {restore && backup.fileInput}
    </section>
    {role === 'owner' && lock && <section className="sb-workspace-settings-section" aria-label="Editor session">
      <h2>Editor session</h2>
      <p>Lock closes this editor and keeps your draft on this device. It does not erase local data.</p>
      <div className="sb-workspace-settings-actions"><Button type="button" size="sm" disabled={lock.busy} onClick={lock.onLock}>Lock project</Button></div>
    </section>}
    {role === 'local' && legacy}
  </div>;
}
