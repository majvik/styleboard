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

## Экспорт Styleboard

Отметь карточки **Approve** и выбери **Export approved Styleboard references**. ZIP охватывает все одобренные карточки, включая те, что за пределами экрана:

- `design.md`: раскладка, состав доски, относительные ссылки и статус каждого референса. Структура опирается на [спецификацию Google Labs DESIGN.md](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md). Референсы не выдаются за утверждённые цвета, шрифты или токены.
- `media/`: доступные оригиналы поддерживаемых растровых изображений и видео без перекодирования. Локальные файлы берутся из хранилища браузера.
- `links.md`: публичные сайты и источники, если есть. Пароли, параметры доступа и фрагменты не переносятся.

Если файл недоступен или хост запрещает CORS, экспорт всё равно создаёт архив и указывает причину в `design.md`. Сайты и SVG не включаются как исполняемые документы. Медиа: не более 96 МиБ на файл, 384 МиБ в сумме. Если скачивание не началось, выбери Export ещё раз: готовый ZIP доступен минуту.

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
