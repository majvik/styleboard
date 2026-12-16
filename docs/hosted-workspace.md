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
2. Against the verified intended D1 only, apply the [full schema](sql/hosted-workspace.sql)
   for a new instance. An existing hosted instance must explicitly apply the
   [additive catalog migration](sql/hosted-catalog.sql) if not already present,
   then [board comments](sql/hosted-comments.sql) and [Moodboard pin threads](sql/hosted-card-comments.sql) if not already present, followed by
   [Moodboard comment deletion](sql/hosted-card-comment-removals.sql) before serving this code.
   If your deployment already has the pin thread migration, only apply the new deletion migration.
   Do not re-seed an existing workspace. The ordinary board routes remain independent of the
   comment tables; the updated Moodboard comment routes require this schema. No migration runs on a request. The configured workspace ID anchors
   that instance's owner catalog and remains a protected, default workspace.
   Provision its row in **sb_hosted_workspaces_v1** using that exact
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

No board/media writes happen on entry. The ordinary editor lists only the
workspaces assigned to this deployment; Projects actions edit that live
catalog when explicitly requested. Archive and permanent deletion stop a
workspace's active Review link; removing a folder does not delete its
workspaces. Permanent workspace deletion removes its saved board records
and share rows, not unrelated workspaces or R2 objects. The default
workspace cannot be archived or deleted. **Save** is the only editor
action that uploads local originals or commits the whole workspace; the
last-edit date comes from persisted owner saves, not visits or shares. A revision
check prevents stale overwrite; a failed save retains the local draft.
Sessions are host-only Secure, HttpOnly and SameSite. Login abuse counters
are not board edits. An interrupted Save can leave unattached staged objects;
define an operator retention policy for orphan uploads before release.

## Approved ZIP export

The owner editor can include original private R2 files for Approved
Styleboard cards. For previously uploaded media, save approval changes
first. The server authorizes the current saved Approved occurrence, and the
browser downloads each original directly from the private bucket using a
short-lived URL and the bucket's exact-origin GET CORS rule. The archive
contains original bytes, not those URLs or the owner's session. Unavailable,
changed, or oversize originals are skipped and counted. Never grant a
public R2 policy to make export work.

Private R2 originals are available only for the owner ZIP, not for
OpenRouter previews. Approved public website links go to `links.md` only
when present. At the design generation limit, ZIP export still works
without `design.md`.

## Review links

From the workspace row in Projects, choose **Share workspace** for that
workspace's saved Moodboard and Styleboard. A pending local draft and other
workspaces are not shared. Private originals are omitted unless explicitly
selected; short-lived R2 URLs expire no later than the link. The key is a
fragment in the URL and goes only to the scoped same-origin review API.
An eye by the name represents a currently active link, based on server
metadata (not on a locally remembered key). **Stop sharing** revokes it
server-side without affecting other workspaces. It cannot claw back files
downloaded before revocation.

Review can Approve existing cards in the linked workspace, undo its own
unsaved approvals, and Save those approvals without a password. Review Save writes
only add approvals; deleted or replaced cards are skipped and reported.
A blocked action such as Reset prompts for the password but is never
automatically run. The right WRITE_PASSWORD for **this deployment**
creates the regular global editor session and navigates out of the share
route, without the key. The server-authorized linked workspace is selected
when available, with ordinary navigation to all other authorized workspaces.
Remaining version-bound approvals can transfer once into that workspace
draft in the same tab, not straight into the cloud. A wrong password stays
in Review or its gate and reveals nothing about other workspaces.

New **#review=…** links support this flow. Older **#project=…** links remain
read-only and never upgrade. Review can never use editor or catalog
endpoints without a separate valid owner session.

## Moodboard comments

On **Moodboard**, turn on **Comments**, choose a point on a card, type or
choose a display name, and post. A card can have multiple pins. Open a pin
to read or reply to its own conversation; the relative position stays fixed
on the card when it moves, resizes or is viewed at another zoom. Names are
labels, not verified accounts. Only the server assigns Owner or Guest.
Styleboard retains its existing board-level comment behavior.

On localhost, Moodboard comments stay in the current browser and workspace,
and are not published when an editor goes online. Hosted comments are stored
separately in D1 when posted. They are not board edits, and do not require
**Save**. Save a newly added card before pinning it on a hosted board.
Removing a card or replacing its media hides old pins rather than attaching
them to the replacement. Existing unanchored Moodboard comments are never
assigned to cards or exposed to new Review recipients.

A pin created without active sharing remains owner-only. Pins posted while
the Review link is active are visible to the owner and anyone holding
that link; do not post secrets. Stop sharing, archive or expiry closes guest
access. A new link starts a new conversation and does not disclose prior
threads or names. Owner replies to an earlier pin remain private; the
interface never automatically resends after the audience changes. Permanent
workspace deletion removes its comments. Demo and legacy project snapshot
links have no shared comment access.

To remove a Moodboard comment, open its pin and select **Delete comment**.
The owner can delete any comment on a current card. A Review guest can
delete only a comment posted with this version of the app, from the
browser that still holds its private deletion receipt and while the same
Review link is valid. Display names do not prove authorship. Older guest
comments without a receipt can only be removed by the owner. Deleting the
first message keeps the pin if replies remain; deleting the last message
removes the pin. This does not change board revisions or Styleboard comments.
