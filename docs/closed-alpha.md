# Styleboard closed alpha

The current branch is for local changes and offline acceptance. There is no
beta release or deployment authorization. The existing public site is not a
test result for the current local branch.

## Accept locally

- Run npm test, npm run typecheck and the Vite build locally. Tests must use
  synthetic workspaces, media, passwords, approvals and mocked services.
- Use [Glisse, Liquid Glass for React](https://glisse.kelvinzhang.com/) as
  the only reference for visual design. Verify the package's compensated
  shape, glass or modal semantics, rather than drawing a replacement style.
- Check the focus path in both hosted and Review gates, project search,
  canvas and intensity settings, native fields and buttons. Keyboard focus
  must stay visible. A separate browser password manager pop-up is not
  rendered by the app.
- Check the [issue log](alpha-issues.md) separately: Node tests do not certify
  an appearance in a browser or a live integration.

## Before any external release

- Obtain separate explicit permission for the intended push, deployment and
  migration. Passing offline tests does not grant it. Do not authorize a run
  by changing CI, Netlify settings, secrets or data as part of local work.
- When authorized, confirm the exact target and commit, stable deployment
  origin, D1 workspace assignment and private R2. Use synthetic data and no
  credentials or records from an unrelated environment.
- Treat the [older beta workflow](closed-beta.md) and [hosted rollout
  guide](hosted-workspace.md) as future references, not current instructions
  to deploy. Report browser or live checks separately from Node tests.
