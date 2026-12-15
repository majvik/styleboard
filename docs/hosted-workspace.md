# Hosted workspace on Netlify

For the full walkthrough, open **Settings → Board storage → Run your own Styleboard** on desktop or open [the setup guide](../public/self-hosting.html) in a browser. The guide is bundled at `/self-hosting.html`; no sign-in is required. It includes the fresh-database SQL, private R2 CORS example, Functions variables and verification steps.

This reference does not authorize changes to an existing installation. Obtain explicit owner approval for migrations. See the [alpha checklist](closed-alpha.md).

A deployed origin starts at **WRITE_PASSWORD / Open project / Access demo**
before loading either board. A bad password opens that browser's local Demo
with an error notice. Missing D1 configuration or an unprovisioned workspace
is an unavailable project, not an empty one. Demo uses separate Local
Storage and IndexedDB; it starts empty, remembers its own draft, and cannot
publish, upload cloud media, or carry its files into the cloud editor.
Loopback dev remains the existing stand-alone local editor.

## Deploy in order

1. Set these names in **Functions** scope for an isolated Netlify environment:
   - **WRITE_PASSWORD**: one shared password for trusted editors on this deploy.
   - **STYLEBOARD_HOSTED_ORIGIN**: exact HTTPS origin, without a slash/path.
   - **STYLEBOARD_HOSTED_WORKSPACE_ID**: the stable workspace assignment;
     never supplied by a link, URL or browser input.
   - **STYLEBOARD_HOSTED_SESSION_SECRET**: a dedicated, cryptographically
     random signing secret (at least 32 characters). Rotate it alongside
     the password if existing sessions must be invalidated immediately.
   - **CLOUDFLARE_ACCOUNT_ID**, **CLOUDFLARE_API_TOKEN**, **D1_DATABASE_ID**:
     scoped D1 credentials for the intended environment.
   - **STYLEBOARD_HOSTED_R2_BUCKET**, **R2_ACCESS_KEY_ID**, **R2_SECRET_ACCESS_KEY**:
     use a separately provisioned private R2 bucket with bucket-scoped keys.
     Keep r2.dev/public/custom domain access off. Never reuse the legacy
     **R2_BUCKET** or **R2_PUBLIC_URL**. R2 CORS must allow the exact hosted
     origin, GET, PUT and Content-Type. CORS is not authentication.
2. Run [the explicit schema](sql/hosted-workspace.sql) against the verified
   intended D1. Provision a row in **sb_hosted_workspaces_v1** using that exact
   configured id, revision zero and a reviewed snapshot. The JSON object
   contains **moodboard** and **styleboard**, each with **width**, **height**,
   and an **items** array. An intentionally new empty workspace can use
   3840×2160 and 3840×3840. An imported card needs a stable id and immutable
   16–96-character URL-safe content version.
3. Existing legacy **sb_items** boards are global, **not automatically
   imported or exposed** under arbitrary workspace IDs. Back up and explicitly
   map only this intended project before optional migration. Keep source
   tables intact and verify every media object and its scoping before
   migrating it. Leave **STYLEBOARD_LEGACY_CLOUD_ENABLED** off in this mode.
4. Verify in a separate test deployment against synthetic D1 and R2: real
   browser roles, stale edits, CORS/upload and bucket privacy. Offline tests
   do not certify the Netlify environment. No live migration is performed
   by an app route or repository change.

No board/media writes happen on entry. **Save** is the only editor action
that uploads local originals or commits the whole workspace. A revision
check prevents stale overwrite; a failed save retains the local draft.
Sessions are host-only Secure, HttpOnly and SameSite. Login abuse counters
are not board edits. An interrupted Save can leave unattached staged objects;
define an operator retention policy for orphan uploads before release.

## Review links

From hosted editor Settings create a link for the exact saved revision.
Review exposes only originally published cards from both boards. Private R2
media is withheld unless explicitly opted in; signed media URLs expire in
at most 120 seconds and no later than the link. Revocation stops new signed
URLs but cannot claw back a previously downloaded file or unexpired URL.
The keyed browser fragment is not sent in ordinary requests; the key travels
only in an authorization header to the scoped review function.

Review can Approve existing cards, undo its own unsaved approvals, and Save
without a password. Writes add approvals only and skip deleted/replaced
cards by content version. A blocked action such as Reset prompts for the
password, but is not automatically run even after successful upgrade.
A scoped editor carries Pending approvals into the local editor draft.

New **#review=…** links support this flow. Older **#project=…** links remain
read-only and never upgrade; publish a new link to use Review. Retain the
revocation credential in the owner's editor browser. An absent revoke key
requires an authorized storage operator, not a read-key bypass.
