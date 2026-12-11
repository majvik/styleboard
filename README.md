# Website Styleboard — Local (macOS)

Тёмный минималистичный мудборд/стайлборд для локального запуска.

## Что внутри
- React + TypeScript + Vite + Tailwind
- Две доски (moodboard / styleboard), локальное хранилище
- Добавление ссылок на сайт/изображение/видео
- Панорамирование как в Miro: Space + drag
- Зум: кнопки, горячие клавиши (⌘/Ctrl +, −, 0), **колесо/пинч с ⌘/Ctrl**
- Сетка 16px, авторазмещение
- HUD: copy, Approve (лента), Delete
- Iframe сайтов ровно 1440×1080

## Локальный запуск

Нужен Node.js 22.13 или новее. Для проверки в браузере используй Chrome на компьютере.

```bash
npm ci
npm run dev
# открой http://localhost:5173
```

Vite проксирует запросы `/api` к локальным Netlify Functions на порту 9999.

Перед релизом запусти `npm test`, `npm run typecheck` и `npm run build`.

## Projects and Settings

Open Projects from the folder button at top left. Projects group independent workspaces, and unfiled ones appear under Workspaces. Pin and rename either, move a workspace between folders, search by name, or restore a workspace from Archive. Removing a folder keeps its workspaces. Within every workspace, the two boards, their artboard sizes and the last view stay separate. New workspaces are stored on this device; permanent deletion removes that workspace’s local snapshots and view, not cloud data or shared cached media. The protected Shared workspace continues to use the original cloud boards. Upgrading the previous project list keeps the existing boards under their original names without copying media.

Open the round Settings button at top right to connect or disconnect your OpenRouter account and find the owner’s Netlify environment-variable setup. Sign-in itself does not send media.

## Styleboard export

Approve the cards you want, then use the download button. It covers the whole board, not just the viewport.

- **`design.md`** (transparent button): connect your own OpenRouter account and explicitly consent to sending up to 24 representative approved thumbnails/video stills. Use only public, non-confidential media without personal data. No original file bytes, site URLs or editor coordinates go to OpenRouter. One validated design per browser visitor session per UTC day. The AI ZIP contains its synthesized guidance, source IDs/relative references and the available original media.
- **`.zip`** (yellow, like Recalc): available when AI is unconfigured, limited or temporarily unavailable. The ZIP contains available originals and, only if there are approved site/link cards with public URLs, `links.md`. It never contains an old, cached or sample `design.md`. No AI calls are made in this mode.
- Original media keeps its bytes; inaccessible CORS/redirected resources, unsupported active formats such as SVG, and out-of-budget files are counted as unavailable. Limits: 96 MiB per media file, 384 MiB total. Links omit credentials, query parameters and fragments except a valid public YouTube video ID. No media provenance URLs are exported.

### Enable the optional AI route

ZIP export works without setup. No production-safe free provider is preselected. Enable only after verifying public commercial use, input handling and availability for your audience with the exact provider. Trial-only NVIDIA and Google AI Studio free routes are not supported here. Set these **server-only** Netlify variables:

- `STYLEBOARD_AI_ORIGIN`: the exact deployed HTTPS origin, without a trailing slash.
- `STYLEBOARD_AI_SESSION_SECRET`: a random 32-byte secret encoded as base64url (43 characters).
- `STYLEBOARD_OPENROUTER_MODEL`: exact image-input/text-output `:free` model ID.
- `STYLEBOARD_OPENROUTER_PROVIDER`: approved OpenRouter provider slug.
- `STYLEBOARD_AI_PUBLIC_USE_VERIFIED=true`: only after reviewing the provider and model terms.

The existing D1 settings are required. The flag does not enable any paid model. Each request verifies zero advertised cost and enforces zero price caps, single provider, no fallbacks and privacy filters. If the route cannot meet these requirements it fails closed to ZIP. The visitor key is in an encrypted, HttpOnly cookie expiring within a day, not the database or browser storage; OpenRouter prefills one-day expiry for its own key. Clearing browser cookies or switching browsers changes the visitor identity, not OpenRouter’s account limit. Revoke a key in the OpenRouter dashboard if desired.

[OpenRouter PKCE](https://openrouter.ai/docs/guides/overview/auth/oauth) · [Provider routing](https://openrouter.ai/docs/guides/routing/provider-selection) · [Google Labs DESIGN.md reference](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md).

## Cloudflare storage setup

The API uses Cloudflare R2 for image/video objects and D1 for board records. It has no Supabase or PostgreSQL runtime fallback. Add these server-side variables to `.env` and Netlify Functions:

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN` with D1 read/write permissions for the selected database
- `D1_DATABASE_ID`
- `R2_ENDPOINT` (`https://<account-id>.r2.cloudflarestorage.com`)
- `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` (R2 Object Read & Write token scoped to the media bucket)
- `R2_BUCKET`
- `R2_PUBLIC_URL` (the bucket's public custom domain or enabled `r2.dev` URL)
- `WRITE_PASSWORD`

The R2 region defaults to `auto`. `netlify/schema.sql` defines the D1 table; the API also creates it idempotently. Configure [R2 bucket CORS](https://developers.cloudflare.com/r2/buckets/cors/) for the app origins with `GET` (ZIP export), `PUT` (uploads) and `content-type`. R2 public URLs require public bucket access; Cloudflare recommends a custom domain for production and limits `r2.dev` to development. Keep all credentials out of client-side variables.

The prior PostgreSQL/Supabase database and objects are untouched. Before switching the deployment, export the old `sb_items` rows and retain a backup. Import them into the new D1 table using a one-time, non-destructive `INSERT OR IGNORE` migration after configuring Cloudflare credentials; existing object URLs remain in the records and continue to reference their current storage until separately copied to R2. No migration runs automatically and no old remote data is deleted.
