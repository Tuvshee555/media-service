# Photo and video uploads: our own media service, never Cloudinary (every project)

Never set up, pay for or add Cloudinary (or another paid photo host). Every project, new or old, uses our own service on Cloudflare R2: repo `github.com/Tuvshee555/media-service` (on the home PC: `C:\Dev\media-service`; clone it if it is missing), live at `https://media-service.tuvshee894.workers.dev`. It speaks Cloudinary's upload and URL format.

- **Connect a project:** follow "Use it in a project" in that repo's README. In short: `npm run new-client -- <name> --vercel <vercel project>`, then `examples/upload.ts` for new code, or change the host in code that uses Cloudinary.
- **Settings:** `MEDIA_ORIGIN`, `MEDIA_CLOUD`, `MEDIA_API_KEY`, `MEDIA_API_SECRET`. One key per project, never shared between projects. The secret stays on the server: never in browser code, `NEXT_PUBLIC_*`, git or a chat.
- **Normal uploads are public** to anyone with the link. Private photos are sent with `type=authenticated` (README). Passports and customer documents stay in the private store they are in now.
- **Old projects still on Cloudinary:** move them when you work on them. Do not delete their old Cloudinary settings or photos until the photos are copied and checked.
- Keep it on the free plan; tell me before anything that could cost money.
- **On a new computer:** clone the repo, `npm install`, `npm run setup-computer`, then `npx wrangler login --device --browser=false` (the owner approves the code).
