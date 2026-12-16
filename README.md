# Website Styleboard

Собирайте референсы в Moodboard и выстраивайте композиции в Styleboard. Можно работать в одном браузере без аккаунтов и ключей или развернуть свой экземпляр с облачным сохранением.

**Как развернуть у себя:** откройте **Settings → Board storage → Run your own Styleboard**. Полная инструкция доступна и без входа: на своём сайте откройте `/self-hosting.html` или откройте [локальную копию](public/self-hosting.html) в браузере.

**Статус: закрытая альфа.** Офлайн-сборка не означает готовность к публикации. Для пуша, деплоя и миграции нужно отдельное подтверждение. [Порядок проверки](docs/closed-alpha.md) · [Журнал проблем](docs/alpha-issues.md).

**Backups:** Settings → Project backup includes both boards and local originals. Restore creates a new local project. External assets stay as references; this private ZIP is not a share link.

## Что внутри
- React + TypeScript + Vite + Tailwind
- Две доски (moodboard / styleboard), локальное хранилище
- Добавление ссылок на сайт/изображение/видео
- Панорамирование как в Miro: Space + drag
- Зум: кнопки, горячие клавиши (⌘/Ctrl +, −, 0), **колесо/пинч с ⌘/Ctrl**
- Сетка 16px, авторазмещение
- HUD: copy, Approved (зелёная обводка), Delete
- Видимые медиа загружаются в пределах бюджета; вне экрана остаётся только состояние доски

## Последний кадр и Autoplay

В редакторе **Autoplay включён по умолчанию** у новых карточек видео и сайтов, а также у старых без сохранённого выбора. Ручное выключение сохраняется отдельно для каждой карточки. Выберите карточку, чтобы увидеть переключатель. На телефоне и планшете кнопки воспроизведения появляются отдельно от карточки.

- **Нагрузка.** В видимой области автоматически работают до двух видео и четырёх сайтов. При двух подряд секундных интервалах с задержками кадров или длительной работой основного потока лимит снижается до одного видео и двух сайтов, затем автоматические запуски приостанавливаются. После шести спокойных интервалов возвращается одна ступень. Сначала сохраняются ручное воспроизведение и интерактивный сайт, затем выбранные и крупные карточки. В фоновой вкладке и при системном ограничении движения автозапуска нет. Эти ограничения не меняют положение переключателя. В Moodboard низкая частота кадров сама по себе не считается перегрузкой: предупреждение внизу слева появляется только при устойчивых задержках основного потока, а не при смене частоты экрана.
- **Отключить всё.** Если браузер ограничил автозапуск из-за нагрузки, появится предупреждение **High load**. Нажмите **Turn off all Autoplay**, чтобы выключить автозапуск на всех досках в этом браузере. Ручное воспроизведение останется доступно. **Enable Autoplay** вернёт прежние настройки карточек.
- **Видео.** Автозапуск идёт по кругу без звука. Пауза вручную отключает его. **Preview frame** сохраняет текущий кадр и также выключает Autoplay. Если кадр недоступен, сразу откроется выбор картинки. Если источник запрещает читать пиксели, редактор может запомнить время воспроизведения, но не новый кадр.
- **Сайт.** Двойной щелчок включает взаимодействие со страницей. Autoplay не разрешает запись экрана. Для сохранения вида после прокрутки в поддерживаемом настольном Chrome покажите всю карточку, выберите **Capture this site** и разрешите захват именно текущей вкладки. Записывается только содержимое выбранной карточки, которое может содержать личные данные. Остановите захват красной кнопкой. После перезагрузки доступ нужно разрешить заново. Сайт может запрещать встраивание, воспроизведение или восстановление позиции прокрутки. **Choose preview image** открывает выбор JPG, PNG или WebP.
- **Сохранение.** В черновике кадр обновляется на этом устройстве. В облачном редакторе нажмите **Save**, чтобы синхронизировать изменения. Превью не передаются в публичный Review или ZIP резервной копии. Вне экрана автозапуск приостанавливается. На насыщенной доске одновременно работают только плееры, для которых есть место в лимите активных медиа.

## Локальный запуск

Версия Node.js LTS закреплена в `.nvmrc` и используется GitHub CI и Netlify. Для локального запуска через nvm:

```bash
nvm install
nvm use
npm ci
npm run dev:local
# http://localhost:5173
```

В режиме `dev:local` доступны локальные доски и ZIP без облачных секретов. Если нужен отдельный синтетический тест Netlify Functions, скопируй `.env.example` в `.env`, заполни только необходимые переменные изолированного окружения и запусти `npm run dev`: он запускает Vite и локальные Functions (9999). Не используй данные или секреты продакшена.

`npm run release:check` выполняет офлайн-тесты, проверку типов и production-сборку. Это тот же набор проверок, который выполняют GitHub CI и Netlify перед успешной публикацией. [Чеклист закрытой альфы](docs/closed-alpha.md).

## Свой экземпляр: Netlify + Cloudflare

1. Подключите свою копию репозитория к Netlify, сохранив параметры из `netlify.toml`. Достаточно корня проекта: статика из `dist` и серверные функции из `netlify/functions`. Публикация одного `dist` не даст входа и сохранения в облако.
2. Для новой пустой D1 примените [схему из этой версии](docs/sql/hosted-workspace.sql). Добавьте исходную строку workspace по образцу из инструкции. Для существующей базы **не добавляйте и не заменяйте строку**: сначала проверьте [порядок обновления](docs/hosted-workspace.md) и резервные копии.
3. Создайте отдельный закрытый R2-бакет. Разрешите в CORS только свой HTTPS-источник, методы `GET`, `PUT` и заголовок `Content-Type`. При ошибках не открывайте публичный доступ к бакету.
4. В Netlify задайте [переменные Functions](docs/hosted-workspace.md#deploy-in-order) для нужного окружения. `STYLEBOARD_HOSTED_WORKSPACE_ID` должен совпасть с ID строки в D1; `STYLEBOARD_HOSTED_ORIGIN` указывается без пути и завершающего слеша. Пароль редактора и секрет подписи сессий должны быть разными. Не публикуйте секреты в Git или `VITE_*`.
5. После изменения переменных пересоберите сайт. В новом профиле до входа запрос `/.netlify/functions/hosted-workspace?op=workspace` должен вернуть `401`. Нажмите **Open project**, авторизуйтесь и проверьте **Save** на тестовом workspace с маленьким изображением. В другом чистом профиле войдите повторно и сверяйте обе доски. **Access demo** сохраняет только в браузере.

Старый Shared и OpenRouter не нужны для облачного хранения. Храните отдельные копии D1 и оригиналов R2: экспорт Approved и ZIP проекта не заменяют бэкап облака.

## Projects and Settings

Open Projects from the folder button at top left. Projects group independent workspaces, and unfiled ones appear under Workspaces. Pin and rename either, move a workspace between folders, search by name, or restore a workspace from Archive. Removing a folder keeps its workspaces. Within every workspace, the two boards, their artboard sizes and the last view stay separate. New workspaces are stored on this device; permanent deletion removes that workspace’s local snapshots and view, not cloud data or shared cached media. The legacy Shared workspace is local by default. It connects to the original cloud boards only when the server is configured and the visitor explicitly connects. The closed-alpha limit is 100 cards per board; existing oversized boards remain intact and cannot grow further. Upgrading the previous project list keeps the existing boards under their original names without copying media.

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

## Legacy Shared only (not the hosted workspace)

Legacy Shared cloud access is off by default. To enable it in an approved, isolated environment only, set `STYLEBOARD_LEGACY_CLOUD_ENABLED=true`, `STYLEBOARD_LEGACY_CLOUD_ORIGIN` to the exact HTTPS origin, and the server-side passphrase in `WRITE_PASSWORD`. The browser does not restore the legacy passphrase after reload. Legacy R2 upload signing is disabled; already-public media links remain public. The API has no Supabase or PostgreSQL runtime fallback. Configure only the storage variables needed by the selected optional features; all stay server-side:

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN` with D1 read/write permissions for the selected database
- `D1_DATABASE_ID`
- `R2_ENDPOINT` (`https://<account-id>.r2.cloudflarestorage.com`)
- `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` (R2 Object Read & Write token scoped to the media bucket)
- `R2_BUCKET`
- `R2_PUBLIC_URL` (the bucket's public custom domain or enabled `r2.dev` URL)
- `WRITE_PASSWORD`

The R2 region defaults to `auto`. `netlify/schema.sql` defines the D1 table; the API also creates it idempotently. For already-published remote media, check [R2 bucket CORS](https://developers.cloudflare.com/r2/buckets/cors/) for `GET` from the exact permitted origin (ZIP export). Use a stable production host and do not regard a public R2 URL as private. Keep all credentials out of client-side variables.

The prior PostgreSQL/Supabase database and objects are untouched. Before switching the deployment, export the old `sb_items` rows and retain a backup. Import them into the new D1 table using a one-time, non-destructive `INSERT OR IGNORE` migration after configuring Cloudflare credentials; existing object URLs remain in the records and continue to reference their current storage until separately copied to R2. No migration runs automatically and no old remote data is deleted.
