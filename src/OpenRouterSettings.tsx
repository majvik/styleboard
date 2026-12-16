import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { Button } from 'glisse';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import type { DesignStatus } from './styleboard-ai';
import './openrouter-settings.css';

type Props = {
  status: DesignStatus & { connected?: boolean };
  busy: boolean;
  checking?: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
};

const refs = {
  account: 'https://openrouter.ai/settings/keys',
  models: 'https://openrouter.ai/models?input_modalities=image&max_price=0',
  providers: 'https://openrouter.ai/providers',
  slugs: 'https://openrouter.ai/docs/api/api-reference/providers/list-providers',
  dashboard: 'https://app.netlify.com/',
  netlify: 'https://docs.netlify.com/build/environment-variables/get-started/',
  d1: 'https://dash.cloudflare.com/?to=/:account/workers/d1',
  token: 'https://developers.cloudflare.com/fundamentals/api/get-started/create-token/',
} as const;

const copy = {
  connect: ['Not connected', 'Sign in with your own OpenRouter account to generate design.md and image tags.'],
  ready: ['Connected', 'Your account is ready. Generation uses your free quota, never the site owner’s.'],
  disabled: ['Site setup required', 'The site owner has not enabled a verified free route. ZIP downloads still work.'],
  daily: ['Daily generation used', 'Your next design.md is available after 00:00 UTC. ZIP downloads are still available.'],
  rate: ['Free quota temporarily limited', 'OpenRouter is limiting requests. You can still download the ZIP without design.md.'],
  busy: ['Generation in progress', 'Another generation is already running. A second request is not needed.'],
  generated: ['Design generated', 'Your daily design has been generated. You can continue downloading media as a ZIP.'],
  unavailable: ['Service unavailable', 'The connection could not be checked. ZIP downloads still work.'],
} satisfies Record<DesignStatus['state'], [string, string]>;

// Glisse Button renders only a button; this keeps native anchor navigation
// while using the same contained secondary glass as neighboring actions.
export function SettingsActionLink({ className, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a {...props} className={['lg-glass lg-button sb-settings-action-link',className].filter(Boolean).join(' ')}
    data-size="sm" data-variant="glass" data-within="" />;
}

function ExternalLink({ href, children, action = false }: { href: string; children: ReactNode; action?: boolean }) {
  const Element = action ? SettingsActionLink : 'a';
  return <Element href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
    {children}<ArrowUpRight aria-hidden="true" size={12} />
  </Element>;
}

function OwnerSetup() {
  return <details className="sb-or-owner">
    <summary>Site owner: Netlify setup <ChevronDown size={16} aria-hidden="true" /></summary>
    <div className="sb-or-guide">
      <p>Open your project in the <ExternalLink href={refs.dashboard}>Netlify dashboard</ExternalLink>, then <strong>Project configuration → Environment variables</strong>. Make these values available to Functions for the deployment you use. Never put secrets in Vite variables or source control. <ExternalLink href={refs.netlify}>Netlify guide</ExternalLink></p>
      <dl>
        <div><dt><code>STYLEBOARD_AI_ORIGIN</code></dt><dd>Your deployed HTTPS site origin only; no path or trailing slash. Plain HTTP localhost and standalone Vite cannot complete this sign-in.</dd></div>
        <div><dt><code>STYLEBOARD_AI_SESSION_SECRET</code></dt><dd>Generate a fresh 32-byte secret on your own computer, then paste its output directly into Netlify’s secret field. This is not an OpenRouter API key.
          <code className="sb-or-command">node -p "require('node:crypto').randomBytes(32).toString('base64url')"</code>
        </dd></div>
        <div><dt><code>STYLEBOARD_OPENROUTER_MODEL</code></dt><dd>Choose an image-input model with text output from the <ExternalLink href={refs.models}>model catalog</ExternalLink>. Copy the exact model ID ending in <code>:free</code>, not its display name.</dd></div>
        <div><dt><code>STYLEBOARD_OPENROUTER_PROVIDER</code></dt><dd>Check the model’s Providers tab and use the exact routing slug shown for its endpoint, not the model author. <ExternalLink href={refs.slugs}>Provider slug reference</ExternalLink>. <ExternalLink href={refs.providers}>Provider policies</ExternalLink></dd></div>
        <div><dt><code>STYLEBOARD_AI_PUBLIC_USE_VERIFIED</code></dt><dd>Set <code>true</code> only after checking that this specific free route permits your public use, supports zero data retention, and does not train on inputs. A free listing alone is not approval.</dd></div>
        <div><dt>Existing Cloudflare D1</dt><dd><code>CLOUDFLARE_ACCOUNT_ID</code> and <code>D1_DATABASE_ID</code> identify the account and board database in <ExternalLink href={refs.d1}>Cloudflare D1</ExternalLink>. For <code>CLOUDFLARE_API_TOKEN</code>, use a server-side token with D1 read/write access for that account. <ExternalLink href={refs.token}>Create a scoped token</ExternalLink></dd></div>
      </dl>
      <p>Redeploy after changing variables, then reopen Settings. No shared OpenRouter API key is required.</p>
    </div>
  </details>;
}

export function OpenRouterSettings({ status, busy, checking = false, onConnect, onDisconnect }: Props) {
  const connected = status.connected ?? (status.state === 'ready' || status.state === 'generated');
  const [label, description] = checking ? ['Checking connection', 'Checking this site’s OpenRouter configuration.']
    : (copy[status.state] ?? copy.unavailable);
  const mayConnect = !connected && (status.state === 'connect' || status.state === 'daily' || status.state === 'rate');
  return <section className="sb-workspace-settings-section sb-or-settings" aria-label="OpenRouter account">
    <div className="sb-or-heading">
      <h2>OpenRouter</h2>
      <span className="sb-or-status" data-connected={connected && !checking} role="status" aria-atomic="true">{label}</span>
    </div>
    <p>{description}</p>
    {!checking && status.provider && (status.state === 'ready' || status.state === 'connect') && <p className="sb-or-provider">Route provider: {status.provider}</p>}
    <div className="sb-workspace-settings-actions">
      <Button className="sb-or-account-action" size="sm" type="button" disabled={busy || checking || (!connected && !mayConnect)}
        loading={busy} onClick={connected ? onDisconnect : onConnect}>{connected ? 'Disconnect OpenRouter' : 'Connect OpenRouter'}</Button>
      <ExternalLink href={refs.account} action>{connected ? 'Manage access' : 'Open my OpenRouter account'}</ExternalLink>
    </div>
    <p className="sb-or-note">Connecting does not send media. Design export uses only Approved previews. Image tags have a separate confirmation and can include unapproved images. Private hosted media stays out of both.</p>
    <OwnerSetup />
  </section>;
}
