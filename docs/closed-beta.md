# Historical beta release checklist

**Not the current release status. Styleboard is in [closed alpha](closed-alpha.md).** Keep this checklist as reference for a future, separately authorized release; do not perform its deployment steps now.

This is a release gate, not evidence that a deployment, real browser, or cloud
end-to-end check has already happened. Use synthetic boards on a separate
private staging site before offering any real user data.

## Default beta

- Start with local workspaces and **ZIP export**. Optional cloud, public sharing
  and OpenRouter must stay off unless the checks below pass for that feature.
  No owner OpenRouter key and no paid AI fallback.
- **100 cards per board** (100 on each tab of a workspace, not 100 across all
  workspaces); images, videos and link cards count alike. Approval, opening,
  editing and deleting are not add operations. Existing oversized boards are
  not truncated: keep the original and reduce the count manually before
  adding more. Preserve a data backup before destructive work.
- Workspaces are stored in that browser, not in the visitor’s accounts on
  other devices. Do not rely on private mode, eviction, clearing local data,
  or browser-profile changes to preserve a board. Verify a reload and the
  save status before closing. For an unsaved board, use its recovery archive;
  it includes only that active board. A media handoff ZIP is not a board backup.
  **Settings → Project backup** prepares a private `.styleboard.zip` with
  board geometry, camera, both boards in each workspace and available local
  originals. **Restore a copy** imports it as a new local project and leaves
  the previous one alone. External media remain URL references and can
  expire; do not share a private backup or assume it contains those bytes.
- Public links, when enabled, are snapshots, not editing access. Local media
  that is not hosted on a public permitted URL cannot be fetched on another
  device using a share link. Only published public/non-confidential materials
  belong in this pilot.

## Reproduce the build

1. Select the exact LTS version in `.nvmrc`; run `npm ci`.
2. Run `npm run release:check` (offline tests, typecheck, Vite); optionally
   `npm run bench:beta` for a 100-card CPU/geometry smoke check. Its timings
   are comparative, not browser frame-rate or deployment measurements.
3. Require the GitHub **Verify Styleboard / verify** check before accepting a
   release commit. Netlify’s repository build runs the same check and will
   not emit a successful publish when it fails. For any legitimate manual
   deploy, run the gate on its exact commit first; a stale local `dist/`
   cannot be treated as a checked release.
4. Record the commit SHA, previous successful deploy, settings/flag state
   (no values of secrets), browser/OS matrix and the outcome. A green build
   does not verify production credentials, policy, storage, providers or
   browser behavior.

## Stage before enabling any server feature

- Use a separate Netlify site/origin with access limited to testers, a
  separate D1 database, separate R2 bucket, and separate scoped credentials.
  Keep production credentials and all real data out of previews, CI and
  staging. Treat the R2 public asset URL separately from authentication to
  the app: known public URLs can be fetched outside the app.
- If migrating, back up the source database/rows and media inventory and retain
  a restore point. Test migration and rollback on a synthetic copy. Check
  item counts and the URLs for both board types before switching; do not
  automatically delete or overwrite prior PostgreSQL/Supabase/R2 data.
- Use one stable HTTPS app origin and stable asset host for the pilot.
  Configure CORS to match the actual stage/production origin (only
  needed methods); never expose credentials in client settings,
  `VITE_*` variables, debug output, share URLs or screenshots.
  See [Netlify environment variables](https://docs.netlify.com/build/environment-variables/overview/).
- Resume legacy shared cloud sync only with an explicit positive decision and
  its exact HTTPS origin, dedicated credentials and tested access. Legacy upload signing is disabled;
  if existing R2 URLs were public they remain public. Otherwise leave the
  documented legacy flag off. For public Share, validate the
  exact share-origin allowlist, expiry/revocation, permissions, and behavior
  in an unsigned session. See [the share contract](project-share.md).
  For OpenRouter, verify the approved exact free model/provider, data
  handling, region, account limits and fallback in staging; leave it off
  until Safari and a real disposable login/download are verified.
- Generated `.netlify/` files and local credentials do not belong in Git.
  Do not remove developer files with `git clean`. If a real credential is
  independently confirmed exposed, revoke/rotate it and handle history as a
  separate explicit incident action, not as part of build cleanup.

## Smoke matrix after browser permission

- Fresh and migrated workspace: add to 99→100, reject a 101st card without
  uploading/storing its bytes or marking a save; delete and add again. Reopen
  a legacy 101+ card board unchanged; edit/delete; never silently truncate.
- Local persistence: test two tabs editing the same board and force a quota
  failure. Unsaved work and the last saved version must both survive: prepare
  a recovery archive, restore a new copy, and compare geometry and local
  originals. Test reload, workspace switch, browser restart and rollback.
- Media/camera: small and max-size artboards, pan/zoom and trackpad at
  fractional zoom, resize, Collect and Shuffle, glass chrome and tooltips,
  CORS/missing source, clipboard and native ZIP download; test at least the
  browsers and device classes offered to testers. Record dropped frames/memory
  on a representative lower-end device rather than inferring FPS from Node.
- Zip only: media/links present according to Approved and no `design.md`.
  AI when separately enabled: no media sent before consent, no paid fallback,
  successful design ZIP persists long enough for an explicit save retry,
  and following ZIP-only exports do not include an old design.
- If cloud is enabled: test two clients, rejected origin/auth, quota/failed
  writes, revision conflicts without lost edits, forced overwrite only after
  verified version, test staging D1 and rollback. Check existing asset URLs separately; legacy R2 uploads stay disabled. If public Share is
  enabled: also test allowed destination origin, link expiry, owner revoke,
  safe external media opt-in and unsigned viewing. No real data is needed.

## Rollback and support

Stop invitations if boards lose data, exports are misleading, or unusual
access/billing occurs. Disable the affected server flag first. Return to the
last known good Netlify deploy if appropriate; do not roll back/delete D1 or
R2 data as a side effect of a code rollback. Keep the affected device session
open if local edits are unsaved. On a private support channel record commit,
browser, rough item count, failed step, and whether it reproduced on a
synthetic board. Do not send project dumps, credentials, private URLs or
unredacted screenshots. Track verified resolution before reopening the pilot.
