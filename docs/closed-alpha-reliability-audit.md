# Closed alpha: reliability audit

**Scope.** From local Astra baseline `e5df2c4`. The owner reported slow,
leaky and unstable behavior and provided phone/tablet screenshots. Findings
below are about repository code, isolated Node/React/SQLite fixtures and
synthetic measurements. They do not certify the public Netlify site, any
existing workspace or an installed browser/mobile device. No deploy or
migration was run.

## Prioritized findings

| Priority | Finding and fix | Remaining risk |
| --- | --- | --- |
| High | Hosted board reads masked the actual browser-storage revision with an in-memory copy. A second open tab could silently overwrite the first tab's draft. Hosted drafts now use a versioned local record for both boards, dimensions and base revision, verify ownership before writes and before cloud Save. A per-tab session journal is written first and retains each tab's exact draft across reload even in a simultaneous shared-write race. Opening a tab alone does not stamp a newer revision onto an old draft. Legacy bytes are preserved; if an older tab changes them mid-migration, publication is blocked. | Shared storage has no cross-document atomic compare-and-swap; no automatic merge occurs. Back up conflicting edits before closing their tab; a session journal is not a long-term backup. The conflict recovery download includes both boards from that tab. Mixed-version collisions intentionally stay blocked: back up the older tab before closing it, or contact the alpha operator to recover its retained legacy entries; the app does not silently choose one branch. Cloud D1 revision comparison is independently authoritative; a real two-tab browser check is still needed. |
| High | A cloud Save could mark a draft clean after a newer canvas resize or another board edit occurred while upload/save was in flight. Save captures its draft version, both canvases, active items and the revision submitted, rechecks local ownership after upload, and leaves newer edits pending instead of calling them saved. A response must affirm the requested workspace and next revision with both boards. | Conflict recovery is a backup, not an automatic per-card merge. A lost connection after the server commits is deliberately reported as unconfirmed; check the workspace before retrying. |
| High | Hosted requests could leave an unresponsive gate, save, or upload pending. Local deadline cancels stalled response/body reads and direct uploads; a timeout is not treated as success or proof the server did not commit. | Network loss during a staged R2 upload can still leave workspace-scoped unused objects. An operator needs a retention/cleanup policy; do not delete them automatically in this release. |
| High | A previously issued Review media URL has different revocation limits than the live Review capability. Backend fixes and proofs are in [Privacy audit](closed-alpha-privacy-audit.md). | Stop sharing disables the link and new authorizations; a private R2 URL already issued may remain usable until its short expiry (at most 120 seconds under the app's signer). Bytes already copied/downloaded cannot be recalled. |
| Medium | Phone/tablet chrome had a decorative glass underlay beneath already styled controls and animation work while compact. Responsive code now separates toolbar locations without double surfaces, retains static dots, reduces compact canvas backing pixels and limits tablet effects. | Screenshots establish the before state only. Check 407×867 and a tablet with safe area enabled, scroll, rotation, native touch, spacing and focus on real devices. |
| Medium | The hosted editor retains draft content locally and has no explicit lock/logout flow. | Reported as an operational risk, not changed here. Do not use sensitive workspaces on a shared or untrusted browser profile. A deliberate lock/sign-out plus local-retention controls and session-expiry verification remain required before expansion. |

## Acceptance and proof boundary

| Flow | Offline evidence | Still unverified |
| --- | --- | --- |
| Fresh Demo; return to Demo | Namespace isolation starts blank without adopting standalone/hosted content; writes stay isolated and persist in the in-memory storage fixture. Source and role tests keep Demo out of cloud and AI controls. | Actual private browsing/quota, storage after closing/reopening a device. |
| Two open owners; slow/offline Save; retry | Mocked real client Save callback cancels a stale local draft before the request, preserves later size edits, reports uncertain/failing saves, and uses the captured revision; SQLite handler rejects stale workspace CAS instead of overwriting accepted boards. | Simultaneous two-tab browser race, slow upload recovery and actual D1 state. |
| Review wrong password, correct password, Stop/expiry | Real route tests on per-instance fixtures prove wrong password stays Review, verified owner can switch context, read/approve is workspace-scoped, Stop/revoke/expiry prevent later workspace reads or writes, and review saves cannot contain a full owner snapshot. Tests also cover navigation and one-use, revision-bound pending approval handoff. | Live Netlify and Cloudflare R2 response/cache behavior, historical deployments/schema, existing private data. |
| Phone/tablet/desktop | TS/JSX/CSS assertions, geometry and React rendering tests for top tabs/Reset; independent bottom Save (phone fills safe width, tablet right-aligned and compact); static dots in compact modes, Approve-only tile editing with video/link playback; desktop controls unaffected by compact flags. | Screenshot comparison of the after state, WebKit/Safari/Android, touch focus/keyboard, OS motion and screen-reader behavior. |
| 100 media cards | `npm run bench:beta`: mixed image/video/site fixture, 65,536² board, 1,440×900 viewport, 180 warm CPU samples. Enforces at most 68 passive preview slots, no passive videos, and never more visible scene entries than source cards. Timing is informational; see recorded run below. | React commit, rasterization, decoding, broken remote URLs, touch-frame pacing and memory under a sustained browser session. A CPU p95 here is not a 60 fps claim. |
| Export and project backup/Restore | ZIP construction and independent CRC fixture, approved-only selection, unavailable asset reporting, original test bytes, both-boards backup/restore, IDB staged rollback and catalog conflict behavior. | Actual browser save prompt and permission, owner-private media export (the existing ZIP loader does not follow its protected R2 redirect), deployed R2 asset eligibility and clipboard. Do not weaken the authenticated endpoint or assume the private asset was archived. |
| Pan/zoom, drag/resize, Shuffle, repeated opens | Pure scene/gesture and solver fixtures, approval positioning, switch/restore isolation, compact pointer behavior, React duplicate-editor regression and truthful no-op handling. | Real touch gestures and pointer capture in Safari, GPU rendering/input in long sessions. |

For repeatability, record Node version/machine and keep synthetic measurement
separate from release acceptance. For a future real-device check, start with
100 test cards, one 65,536-sized workspace, a 10-minute pan/zoom/edit loop,
and two authorized sessions. Record interaction p95 against a 16.7 ms frame
budget on the actual device, loaded previews (≤68 passive), peak/settled
memory, any duplicated editor root, and time to acknowledge Save. Do this
only with explicit permission and disposable test data.

## Verification run

- Node 24.24.0 closed-alpha run: baseline 0.118 ms CPU p95; integrated compact source 0.082–0.098 ms p95 in two runs. Observed run-to-run variance; neither measures app FPS.
- Independent compact performance pass: 0.189 ms p95 for the 100-card
  scene/media selector; Collect on the separate 100-card fixture p95 13.0 ms.
  Compact overview backing pixels reduced 75% at 1,024×768 @2×. These are
  different runs and do not imply that the app's rendering improved by a
  particular percentage.
- Final checks: 248 offline fixtures, strict TypeScript, Vite production
  build with output disabled and whitespace validation. The suite includes
  exact overlapping storage writes, quota failure after tab journaling,
  corrupted/mismatched Save acknowledgements and both-board recovery.
- Repo remains closed alpha. Historical rollout documentation, if needed,
  is in [Hosted workspace](hosted-workspace.md).
