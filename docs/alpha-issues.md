# Closed-alpha issue log

Last updated: 2026-12-11. Local fixes are not a change to the deployed site.
Public reference: [https://styleboard.netlify.app/](https://styleboard.netlify.app/).

| Report | Recorded evidence | Status |
| --- | --- | --- |
| Hosted password focus outline | Screenshot: WRITE_PASSWORD has a bright rectangular outline inside a rounded shell. In an authorized public read-only Cloud Chrome check, Tab gave the inner input a solid gray 2px outline, 2px offset and 0px radius. Its Glisse wrapper had a 20px radius. The general app rule overrides the Glisse reset on the inner input while Glisse independently supplies the wrapper focus ring. | Reproduced on the public gate; local source now uses a single field-focus policy on its Glisse shell. Not deployed or visually retested. |
| Hosted gate surface | Screenshot: the outer gate frame looks rectangular with a faint outline and no visible glass over the dark background. | Check actual Glisse shape/material and shell CSS. |
| Password manager pop-up | Screenshot: a separate iCloud Passwords pop-up appears by the field. Behavior depends on the local browser or extension. | Outside app styling; not reproduced or controlled by Styleboard. |
| Intermittent duplicate viewport · alpha blocker | Seen both on local 127.0.0.1:5174 and on the public Netlify site. Public screenshot: Moodboard 3840×2160, Shared workspace, Projects sidebar open; the old keyboard-shortcut tail appears above a displaced toolbar and the empty-board guide appears again below it. This is not limited to dev/HMR. Public Demo reproducible: Access demo → click Projects to open → click the expanded Projects launcher to close. The direct editor count grows 1 → 2 → 3 and old sidebar states remain. Changing boards alone did not add a viewport. | Source cause: the editor and its tooltip sibling had identical React keys; with the leading empty notice slot, React could abandon the old editor DOM on a parent render. The local fix uses distinct workspace-scoped keys, without overflow masking. No live verification of the fix or deployment. |
| Other public-site issues | Owner reported additional issues on the public link, without individual symptoms or steps yet. | Awaiting concrete descriptions; not reproduced or inferred. |

Public baseline, 2026-12-11: the gate loaded and displayed the password field
and Access demo. No application console errors or warnings were observed
during load and Tab focus. One browser-extension metadata error was seen;
it was not an app console error and is not tied to the iCloud pop-up.
In a separately supplied 660-line console export, recurring errors were
also from the extension background script: missing receiver/closed port,
back-forward cache, missing frame, or undefined href/postMessage. No
application, Netlify or asset error appears in the supplied export; this
does not clear unrelated user-reported issues.
No password, sign-in, workspace action, data or deployment was used. The
deployed commit SHA was not verified. This does not authorize further
browser activity, sign-in, release or changes to that deployment.
