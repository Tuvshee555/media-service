// Uploads a backup folder, keeping each file's old Cloudinary public id, so an old link works again
// with only its host changed. Expects <folder>/image/upload/[v123/]<public id>.<ext>.
//
//   MEDIA_ORIGIN=… MEDIA_CLOUD=… MEDIA_KEY=… MEDIA_SECRET=… npm run import -- <folder>
//
// Files already on the service are skipped, so it can be run again after a failure.
import fs from "node:fs";
import path from "node:path";

import { sign, sniff } from "../src/lib.js";

const { MEDIA_ORIGIN: origin, MEDIA_CLOUD: cloud, MEDIA_KEY: key, MEDIA_SECRET: secret } = process.env;
const folder = process.argv[2];
if (!folder || !origin || !cloud || !key || !secret) {
  console.error("Usage: MEDIA_ORIGIN, MEDIA_CLOUD, MEDIA_KEY, MEDIA_SECRET set; npm run import -- <folder>");
  process.exit(1);
}

const root = path.join(folder, "image", "upload");
const files = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
const count = { uploaded: 0, skipped: 0, failed: 0 };

for (const entry of files) {
  const file = path.join(entry.parentPath, entry.name);
  const id = path.relative(root, file).split(path.sep).join("/").replace(/^v\d+\//, "");
  const url = `${origin}/${cloud}/image/upload/${id}`;
  try {
    if ((await fetch(url, { method: "HEAD" })).ok) {
      count.skipped++;
      continue;
    }
    const bytes = fs.readFileSync(file);
    // The service names a file by its real type, so a PNG saved as .jpg would land on another link.
    const ext = path.extname(id).slice(1).toLowerCase().replace("jpeg", "jpg");
    if (sniff(bytes)?.ext !== ext) throw new Error(`is ${sniff(bytes)?.ext ?? "unknown"}, link says ${ext}`);
    const params = { public_id: id.replace(/\.[^.]+$/, ""), timestamp: String(Math.floor(Date.now() / 1000)) };
    const form = new FormData();
    for (const [name, value] of Object.entries({ ...params, api_key: key, signature: await sign(params, secret, "SHA-256") })) form.append(name, value);
    form.append("file", new Blob([bytes]), entry.name);
    const response = await fetch(`${origin}/v1_1/${cloud}/image/upload`, { method: "POST", body: form });
    if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
    count.uploaded++;
  } catch (error) {
    count.failed++;
    console.error(id, error.message);
  }
}
console.log(count);
process.exitCode = count.failed ? 1 : 0;
