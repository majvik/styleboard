# Changelog

## Unreleased · closed alpha

- Local verification and synthetic tests only. A passing build does not authorize release, push, deployment or live data migration.
- Known reports and checks are tracked in the [alpha issue log](docs/alpha-issues.md). See the [alpha checklist](docs/closed-alpha.md).

## 1.0.0

- Two boards with a dark English interface, a floating canvas toolbar, and a bottom tool dock.
- Moodboard shuffle keeps website, image, and video cards and checks that every card fits without overlap before applying a layout.
- Local board copies, board-specific cloud save queues, and protection against stale responses when switching boards.
- Cloudflare R2 for image and video uploads, with HTTP(S) references and board records stored in Cloudflare D1.

### Deployment

Configure the production Netlify site with the server variables in the [README](README.md#cloudflare-storage-setup). Set the production media URL to an R2 custom domain and allow the site origin in the bucket CORS policy. Verify image and video uploads, cloud saves, and switching both boards on the deployed site before announcing the release.

If the deployment has legacy Supabase data, back it up before switching the backend. Move existing records and media only if they are needed on the new deployment. Back up D1 before deploying and keep the previous site deployment available for rollback.
