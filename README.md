# media-service

Our own photo and video host, replacing Cloudinary. A Cloudflare Worker stores files in R2 and
speaks the parts of Cloudinary's API our projects use, so a project keeps its upload code and its
saved links; only the host changes.

| What | How |
| --- | --- |
| Upload photo / PDF (up to 25 MB) | `POST /v1_1/<cloud>/<image\|raw\|auto>/upload`, Cloudinary's signed multipart form |
| Upload video (up to 100 MB) | `PUT /v1_1/<cloud>/video/upload?<signed params>`, the file as the body |
| Delete | `POST /v1_1/<cloud>/<type>/destroy` |
| Show | `GET /<cloud>/<type>/upload/[f_auto,w_640/][v123/]<public id>.<ext>` |

- Signatures are Cloudinary's, SHA-1 or SHA-256, valid for one hour. Each project has its own cloud
  name, key and secret (`CLIENT_<NAME>`; Uudam's is in `CLIENTS`).
- Resizing honours `w_` and `f_`, at fixed qualities. Widths snap to 400, 828, 1200, 1920 or 2160, and each result is stored in R2,
  so visits cost no resizes. If the monthly resize allowance runs out, the original is served.
- Accepted: JPG, PNG, WebP, GIF, AVIF, MP4, WebM, MOV, PDF, judged by content. Not HEIC, SVG or HTML.
- **Uploads are public to anyone with the link**, unless sent with `type=authenticated`. A private file has
  no public address: the project's server reads it with a signed `GET /v1_1/<cloud>/<type>/download` and
  decides who may see it (`cleaning-com`: `src/server/storage/index.ts`). Customer passports and documents
  stay in the private store they are in now.
- Not supported: cropping, blur or other effects, fetching remote URLs, Cloudinary's Admin API.

## First deploy

1. In the Cloudflare dashboard, turn on R2 (it may ask for a card).
2. `npm install`, then `npx wrangler login`
3. `npx wrangler r2 bucket create media-service`
4. `npm run deploy`
5. `npm run new-client -- <name>` for the first project
6. Check it: set `MEDIA_ORIGIN`, `MEDIA_CLOUD`, `MEDIA_KEY`, `MEDIA_SECRET`, then `npm run test:live`

Restore a backup with the same four variables: `npm run import -- <folder>`. It keeps old public ids.

## Use it in a project (new or old)

1. Once per computer: `npm install` here, then `npx wrangler login --device --browser=false`.
2. `npm run new-client -- <name> --vercel <vercel project>` makes the project's own key and saves four
   settings in Vercel: `MEDIA_ORIGIN`, `MEDIA_CLOUD`, `MEDIA_API_KEY`, `MEDIA_API_SECRET`.
   The same four are in `.env.<name>` here, for the project's `.env.local`.
3. New project: copy `examples/upload.ts`.
   Project that uses Cloudinary: keep its code and
   - with the `cloudinary` package, pass `upload_prefix: MEDIA_ORIGIN`, `cloud_name: MEDIA_CLOUD` and the key and secret;
   - with direct `fetch`, replace `https://api.cloudinary.com` with `MEDIA_ORIGIN`;
   - where it checks or resizes `res.cloudinary.com` links, accept `MEDIA_ORIGIN` too (also `images.remotePatterns`);
   - send videos over 25 MB with the `PUT` call above.
4. Upload a photo and a video in the project's admin, and look at the page in a browser.

The secret stays on the server: never in browser code, `NEXT_PUBLIC_*`, git or a chat. Private files
are sent with `type=authenticated`, never as a normal upload.

## Limits to watch (Cloudflare free plan, checked 2026-12-02)

100,000 Worker requests a day; 10 GB stored and 10 million reads a month on R2; 5,000 resizes a
month. Storage beyond the R2 allowance is billed, so check the dashboard now and then.

## Develop

`.dev.vars` holds a local `CLIENTS=…`; `npm run dev` runs everything with emulated storage.
`npm test` checks the rules, `npm run test:live` the running service.
