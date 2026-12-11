import { useEffect, useState } from 'react';
import { Button, Modal } from 'glisse';
import { ChevronDown, Cloud, CloudOff, HardDrive } from 'lucide-react';
import { remoteSetupStatus, verifyRemoteSetup, type SetupStatus } from './remote';

const settings = [
  { key: 'd1Configured', label: 'Board database', variables: 'CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, D1_DATABASE_ID' },
  { key: 'r2Configured', label: 'Image and video storage', variables: 'R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_URL' },
  { key: 'writePasswordConfigured', label: 'Editing password', variables: 'WRITE_PASSWORD' },
] as const;

export function BoardStorageDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setChecking(true);
    setStatus(null);
    async function check() {
      const configuration = await remoteSetupStatus();
      const connection = configuration?.ready ? await verifyRemoteSetup() : null;
      if (active) {
        setStatus(configuration ? { ...configuration, ...connection } : null);
        setChecking(false);
      }
    }
    void check();
    return () => { active = false; };
  }, [open, attempt]);

  const connected = status?.ready && status.d1Reachable && status.r2Reachable && status.writePasswordConfigured;
  const incomplete = status && !status.ready;
  const Icon = connected || checking ? Cloud : incomplete ? HardDrive : CloudOff;
  const title = checking ? 'Checking cloud storage…' : connected ? 'Cloud storage is connected' : incomplete ? 'Cloud setup is incomplete' : 'Cloud connection unconfirmed';
  const description = checking ? 'Checking where this site can save your boards.'
    : connected ? 'Choose Save on the board to publish your changes. Anyone with the site link can view the saved board.'
    : incomplete ? 'You can work in this browser now. To share saved boards across devices, the site owner needs to finish setup.'
    : 'You can keep working in this browser. Check the connection again before saving to the cloud.';

  // Keep the frosted glass, but never let the modal's idle rehearsal bend the artboard sibling.
  return (
    <Modal className="sb-setup-modal" data-glisse-refraction="off" open={open} onOpenChange={visible => { if (!visible) onClose(); }}
      title="Board storage" size="md" footer={<>
        {!connected && !checking && <Button className="sb-setup-footer-button" onClick={() => setAttempt(n => n + 1)}>Check again</Button>}
        <Button className="sb-setup-footer-button sb-setup-done" tint="#85c5ff" onClick={onClose}>Back to board</Button>
      </>}>
      <div className="sb-storage-content">
        <div className="sb-storage-summary" role="status" data-connected={!!connected}>
          <div className="sb-storage-symbol"><Icon size={22} strokeWidth={1.4} aria-hidden="true" /></div>
          <div><h2>{title}</h2><p>{description}</p></div>
        </div>
        {connected && <p className="sb-storage-access">An editing password is required to save changes, upload media, or clear a shared board.</p>}
        <details className="sb-setup-details" key={String(open)}>
          <summary>Setup for site owners <ChevronDown size={16} strokeWidth={1} aria-hidden="true" /></summary>
          <div className="sb-storage-guide">
            <p>In your Netlify project, open <strong>Environment variables</strong> and add the settings below. Keep secret values on the server.</p>
            <dl>{settings.map(({ key, label, variables }) => (
              <div key={key}><dt>{label}{status && !status[key] && <small>Missing</small>}</dt><dd>{variables}</dd></div>
            ))}</dl>
            <p>For a custom storage endpoint or region, set <code>R2_ENDPOINT</code> or <code>R2_REGION</code>. After changing settings, redeploy and reopen Board storage.</p>
            {status?.d1Reachable === false && <p>The board database could not be reached. Check the D1 database ID and API token.</p>}
            {status?.r2Reachable === false && <p>The media bucket could not be reached. Check the R2 bucket name and access keys.</p>}
          </div>
        </details>
      </div>
    </Modal>
  );
}
