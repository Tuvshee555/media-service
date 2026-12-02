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
  name, key and secret in the `CLIENTS` secret.
- Resizing honours `w_` and `f_`, at fixed qualities. Widths snap to 400, 828, 1200, 1920 or 2160, and each result is stored in R2,
  so visits cost no resizes. If the monthly resize allowance runs out, the original is served.
- Accepted: JPG, PNG, WebP, GIF, AVIF, MP4, WebM, MOV, PDF, judged by content. Not HEIC, SVG or HTML.
- **Everything is public to anyone with the link.** Never store customer documents, passports or
  private job photos here. Cloudinary's `authenticated` uploads are refused.
- Not supported: cropping, blur or other effects, fetching remote URLs, Cloudinary's Admin API.

## First deploy

1. In the Cloudflare dashboard, turn on R2 (it may ask for a card).
2. `npm install`, then `npx wrangler login`
3. `npx wrangler r2 bucket create media-service`
4. `npm run deploy`
5. `npx wrangler secret put CLIENTS` and paste `{"<cloud>":{"key":"<random>","secret":"<long random>"}}`
6. Check it: set `MEDIA_ORIGIN`, `MEDIA_CLOUD`, `MEDIA_KEY`, `MEDIA_SECRET`, then `npm run test:live`

Restore a backup with the same four variables: `npm run import -- <folder>`. It keeps old public ids.

## Connect a project

- `cloudinary` npm package: add `upload_prefix: "https://<media host>"` to `cloudinary.config`.
- Direct `fetch`: replace `https://api.cloudinary.com` with the media host.
- Where the app checks for or resizes `res.cloudinary.com` links, accept the media host too.
- Videos sent as a multipart form need the `PUT` call above once they pass 25 MB.

## Limits to watch (Cloudflare free plan, checked 2026-12-02)

100,000 Worker requests a day; 10 GB stored and 10 million reads a month on R2; 5,000 resizes a
month. Storage beyond the R2 allowance is billed, so check the dashboard now and then.

## Develop

`.dev.vars` holds a local `CLIENTS=…`; `npm run dev` runs everything with emulated storage.
`npm test` checks the rules, `npm run test:live` the running service.
