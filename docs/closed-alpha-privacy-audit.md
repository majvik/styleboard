# Closed-alpha hosted access and privacy audit

Scope: source review and synthetic in-memory SQLite/HTTP tests for the hosted
Netlify adapter, catalog, Review and storage flows. No real workspace, Netlify
settings, Cloudflare bucket, credential, browser, migration or provider payload
was inspected. The earlier shipped site is not evidence about this code.
These findings do not establish that any real information was disclosed.

## Corrected in the local backend

| Priority | Finding and defensive correction |
| --- | --- |
| P1 | **Review handoff.** The Review gate resumes an existing editor with an empty password field. The API now accepts that only with a valid host-only owner session and a still-valid, instance-scoped link; it never extends the session or counts this as a password attempt. A link alone does not authorize editor access. |
| P1 | **Stop sharing and archived workspaces.** The Review read revalidates a link and its saved revision before returning prepared private URLs. A revoked link, absent deployment root, or changed source snapshot cannot release the prepared response. Already issued signed URLs have a separate lifetime below. |
| P1 | **Review source URLs.** In addition to query strings, fragments, private host patterns and known credential paths, long token-shaped path segments and encoded control characters are now omitted. This is conservative filtering, not proof that a link is public. |
| P2 | **Routing and cache boundaries.** The hosted API rejects conflicting browser origins/fetch sites, accepts only bounded JSON for writes, and sends explicit no-store instructions to browsers and the Netlify CDN for JSON and owner media redirects. Password attempt buckets and Review publication quotas are separated by instance. |
| P1 | **Lock on shared devices.** Owner login now reports its absolute deadline. The app closes the owner view at expiration or browser Lock, asks the same-origin API to expire the cookie, and keeps the browser draft. A locked browser won't automatically reopen the editor from a Review link. Rotating the deployment password or signing secret still rejects old cookies. |
| P1 | **Destructive confirmations.** The server now accepts the name confirmed by the owner UI and atomically compares both that name and the current workspace revision before deletion. A reissued Review link no longer reuses an expiry stamp that an older Stop sharing confirmation can match. |
| P2 | **Cloud Save latency.** New object metadata checks run with bounded parallelism (eight at a time); a missing or invalid object still prevents the single revision-checked commit. |

The existing tests also cover Demo/gate authorization, catalog isolation even
in the same database, additive and repeatable catalog migration, explicit
opt-in for private originals, one-workspace Review and monotonic approval-only
writes. SQL access and revision checks stay bound to the specific workspace.

## Before authorizing any external deployment

1. **P1: R2 privacy and revocation.** Verify private bucket access and exact
   browser CORS policy against a synthetic deployment, including upload,
   READ, media ranges and actual object response headers. API no-store does
   not control the R2 object's response. Set and verify private/no-store
   metadata for new and retained originals before sharing sensitive media.
   An already issued R2 GET may remain usable for up to 120 seconds after
   Stop sharing, and a downloaded copy cannot be recalled. If revocation
   must take effect for every subsequent media request, use a private edge
   streaming path that rechecks authorization and never hands out reusable
   storage URLs. Do not change the live bucket or object metadata ad hoc.
2. **P1: What Share actually publishes.** A bearer link exposes the saved
   selected workspace and visible card metadata to anyone with the link;
   public-looking external URLs are not verified public. Opting out of
   private originals leaves placeholders, not an empty inventory. For a
   stricter privacy guarantee, make external URL disclosure separately
   opt-in, or share only explicitly selected references.
3. **P1: Shared device use.** Lock covers the current browser's owner view
   and cookie, not retained local data. Browser storage is not encrypted by
   WRITE_PASSWORD. An offline Lock can close the UI without confirming cookie
   removal; it does not revoke an already copied cookie or undo an in-flight
   Save. Verify expiry, cross-tab behavior, a blocked-storage browser and
   network failure in an approved synthetic deployment. Do not rely on
   the browser Lock as a disk purge or as a device-wide security boundary.
4. **P1: Separate deployment identities.** Configure a different explicit
   D1 anchor, password and signing secret per isolated environment. Keep
   the legacy global boards API disabled on the hosted deployment; legacy
   read-only project share is a separate opt-in feature. Apply the
   existing catalog migration only after owner approval, a backup, and
   explicit verification of the target D1. Confirm Function-only secrets,
   never public build variables, and verify real platform logs exclude
   authorization, cookies and body payloads.
5. **P2: Storage lifecycle and client compatibility.** Metadata validation
   is not binary-format validation or a durable object lock. Plan immutable
   new staged uploads and cleanup of orphan uploads/contents whose workspace
   was permanently deleted; deleting D1 records does not remove R2 bytes.
   Verify worst-case save, slow uploads, network loss and video range reads
   on test infrastructure. Signed PUT headers and any extra CORS headers
   for future changes must be verified together.
6. **P2: ZIP and OpenRouter.** Ordinary approved media export rejects
   authenticated hosted preview redirects. To include private cloud media in
   a ZIP, resolve a server-authorized record by workspace and card, then
   download from the exact expected private storage origin with bounded
   reads and no cross-origin credentials. Never record signed URLs in the
   archive, and exclude those private assets from AI preview generation by
   default. Existing opt-in sends only prepared preview images; a
   consent notice is not a data classification or a provider audit.
