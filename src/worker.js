import { contentTypeFor, parseDelivery, planVariant, safePublicId, signatureMatches, sniff } from "./lib.js";

/**
 * A small stand-in for the parts of Cloudinary our projects use, on Cloudflare R2:
 *
 *   POST /v1_1/<cloud>/<image|video|raw|auto>/upload    signed multipart upload (small files)
 *   PUT  /v1_1/<cloud>/video/upload?<signed params>     raw body, streamed to R2 (videos)
 *   POST /v1_1/<cloud>/<type>/destroy                   signed delete
 *   GET  /<cloud>/<type>/upload/[transforms/][v123/]<public id>.<ext>
 *
 * Files are stored without the version number, as Cloudinary does: the version in a URL only
 * busts caches.
 *
 * Private files: upload and destroy with type=authenticated. They live under _private/, which no
 * delivery address can name, and are read only with a signed request, by the project's own server:
 *
 *   GET /v1_1/<cloud>/<type>/download?public_id=…&format=…&type=authenticated&timestamp&api_key&signature
 */

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, POST, PUT, OPTIONS",
  "access-control-allow-headers": "content-type, range, x-requested-with",
  "access-control-expose-headers": "content-length, content-range, etag",
};
// A multipart body is held in memory (a Worker has 128 MB), so videos use PUT.
const MAX_MULTIPART = 25 * 1024 * 1024;
const MAX_PUT = 100 * 1024 * 1024;
const YEAR = "public, max-age=31536000, immutable";
const VIDEO_TYPES = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" };

const json = (body, status = 200) => Response.json(body, { status, headers: { ...CORS, "cache-control": "no-store" } });
const fail = (status, message) => json({ error: { message } }, status);

/**
 * Each project's key is its own secret, CLIENT_<NAME> = {"key": "...", "secret": "..."}, so adding one
 * (scripts/new-client.mjs) never needs the others. CLIENTS holds the first one, Uudam's.
 */
function clientFor(env, cloud) {
  const own = env[`CLIENT_${cloud.toUpperCase().replaceAll("-", "_")}`];
  if (own) return JSON.parse(own);
  const clients = JSON.parse(env.CLIENTS || "{}");
  return Object.hasOwn(clients, cloud) ? clients[cloud] : null;
}

async function authorize(env, cloud, params) {
  const client = clientFor(env, cloud);
  if (!client?.key || !client?.secret || params.api_key !== client.key) return "Unknown cloud name or api_key";
  const age = Math.abs(Date.now() / 1000 - Number(params.timestamp));
  if (!(age < 3600)) return "Stale request";
  if (!(await signatureMatches(params, client.secret))) return "Invalid Signature";
  return null;
}

async function dropVariants(env, key) {
  const listed = await env.MEDIA.list({ prefix: `_variants/${key}/` });
  if (listed.objects.length) await env.MEDIA.delete(listed.objects.map((object) => object.key));
}

/** Where an asset is stored; null for a type we do not know. */
function storagePrefix(cloud, type, access = "upload") {
  if (access === "upload") return `${cloud}/${type}/upload/`;
  return access === "authenticated" ? `_private/${cloud}/${type}/` : null;
}

function newPublicId(params) {
  const id = params.public_id || Array.from(crypto.getRandomValues(new Uint8Array(20)), (n) => (n % 36).toString(36)).join("");
  return safePublicId(params.folder ? `${params.folder}/${id}` : id);
}

function uploaded(url, cloud, type, publicId, ext, bytes, size = {}) {
  const version = Math.floor(Date.now() / 1000);
  // A raw asset's extension is part of its public id.
  const id = type === "raw" ? `${publicId}.${ext}` : publicId;
  const secure_url = `${url.origin}/${cloud}/${type}/upload/v${version}/${publicId}.${ext}`;
  return json({ public_id: id, version, resource_type: type, type: "upload", format: ext, bytes, url: secure_url, secure_url, ...size });
}

async function readFile(entry) {
  if (entry && typeof entry === "object") return new Uint8Array(await entry.arrayBuffer());
  const data = typeof entry === "string" && entry.match(/^data:[^,]*;base64,(.+)$/s);
  if (!data) return null; // remote URLs are not fetched: the caller sends the bytes
  try {
    return Uint8Array.from(atob(data[1].replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

async function upload(request, env, url, cloud, requested) {
  // Counted as it arrives: the cloudinary npm package sends no Content-Length.
  let received = 0;
  const limited = request.body?.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > MAX_MULTIPART) controller.error(new Error("too large"));
      else controller.enqueue(chunk);
    },
  }));
  const form = limited && (await new Response(limited, { headers: { "content-type": request.headers.get("content-type") || "" } }).formData().catch(() => null));
  if (received > MAX_MULTIPART) return fail(413, "File size too large. Maximum is 25 MB (send videos with PUT)");
  if (!form) return fail(400, "Expected multipart/form-data");
  const params = {};
  for (const [name, value] of form) if (name !== "file" && typeof value === "string") params[name] = value;

  const denied = await authorize(env, cloud, params);
  if (denied) return fail(401, denied);
  if (!storagePrefix(cloud, requested, params.type || undefined)) return fail(400, "type must be upload or authenticated");
  const isPrivate = params.type === "authenticated";

  const bytes = await readFile(form.get("file"));
  if (!bytes?.length) return fail(400, "Send the file's bytes; remote URLs are not fetched");
  // The type comes from the bytes, never from the name or header: no HTML or SVG gets in.
  const kind = sniff(bytes);
  if (!kind) return fail(400, "Unsupported file type (JPG, PNG, WebP, GIF, AVIF, MP4, WebM, MOV or PDF)");
  if (requested !== "auto" && requested !== kind.type) return fail(400, `This is not a ${requested} file`);

  const publicId = newPublicId(params);
  if (!publicId) return fail(400, "Invalid public_id or folder");
  const key = `${storagePrefix(cloud, kind.type, params.type || undefined)}${publicId}.${kind.ext}`;
  let size = {};
  if (kind.type === "image") {
    const info = await env.IMAGES.info(new Blob([bytes]).stream()).catch(() => null);
    if (info?.width) size = { width: info.width, height: info.height };
  }
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: contentTypeFor(kind.ext) } });
  if (isPrivate) return json({ public_id: publicId, resource_type: kind.type, type: "authenticated", format: kind.ext, bytes: bytes.length, ...size });
  if (params.public_id) await dropVariants(env, key);
  return uploaded(url, cloud, kind.type, publicId, kind.ext, bytes.length, size);
}

async function uploadStream(request, env, url, cloud) {
  const params = Object.fromEntries(url.searchParams);
  const denied = await authorize(env, cloud, params);
  if (denied) return fail(401, denied);
  if (params.type && params.type !== "upload") return fail(400, "Only public uploads are supported");
  const ext = VIDEO_TYPES[(request.headers.get("content-type") || "").split(";")[0].trim()];
  if (!ext) return fail(415, "Only MP4, WebM or MOV video");
  const length = Number(request.headers.get("content-length"));
  if (!length || !request.body) return fail(411, "Content-Length is required");
  if (length > MAX_PUT) return fail(413, "File size too large. Maximum is 100 MB");
  const publicId = newPublicId(params);
  if (!publicId) return fail(400, "Invalid public_id or folder");
  await env.MEDIA.put(`${cloud}/video/upload/${publicId}.${ext}`, request.body, { httpMetadata: { contentType: contentTypeFor(ext) } });
  return uploaded(url, cloud, "video", publicId, ext, length);
}

async function destroy(request, env, cloud, type) {
  const form = await request.formData().catch(() => null);
  if (!form) return fail(400, "Expected form data");
  const params = Object.fromEntries([...form].filter(([, value]) => typeof value === "string"));
  const denied = await authorize(env, cloud, params);
  if (denied) return fail(401, denied);
  const publicId = safePublicId(params.public_id);
  if (!publicId) return fail(400, "Invalid public_id");
  const prefix = storagePrefix(cloud, type, params.type || undefined);
  if (!prefix) return fail(400, "type must be upload or authenticated");
  const base = `${prefix}${publicId}`;
  // Exactly this asset: "<id>" for raw, "<id>.<ext>" otherwise. Never a neighbour sharing the prefix.
  const listed = await env.MEDIA.list({ prefix: type === "raw" ? base : `${base}.` });
  const keys = listed.objects.map((o) => o.key).filter((key) => (type === "raw" ? key === base : /^\.[a-z0-9]+$/.test(key.slice(base.length))));
  if (!keys.length) return json({ result: "not found" });
  for (const key of keys) await dropVariants(env, key);
  await env.MEDIA.delete(keys);
  return json({ result: "ok" });
}

/** A private file's bytes, for the project's server only. Never cached. */
async function download(env, url, cloud, type) {
  const params = Object.fromEntries(url.searchParams);
  const denied = await authorize(env, cloud, params);
  if (denied) return fail(401, denied);
  const publicId = safePublicId(params.public_id);
  if (params.type !== "authenticated" || !publicId || !/^[a-z0-9]{2,5}$/.test(params.format || "")) return fail(400, "Invalid request");
  const object = await env.MEDIA.get(`${storagePrefix(cloud, type, "authenticated")}${publicId}.${params.format}`);
  if (!object) return fail(404, "Resource not found");
  // No CORS headers: a browser page has no business reading these.
  return new Response(object.body, {
    headers: { "content-type": contentTypeFor(params.format), "content-length": String(object.size), "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
}

function fileHeaders(object, extra = {}) {
  const headers = new Headers({ ...CORS, "cache-control": YEAR, "x-content-type-options": "nosniff", "accept-ranges": "bytes", etag: object.httpEtag, ...extra });
  object.writeHttpMetadata(headers);
  return headers;
}

async function serveOriginal(request, env, key, extra) {
  if (request.method === "HEAD") {
    const head = await env.MEDIA.head(key);
    if (!head) return fail(404, "Resource not found");
    return new Response(null, { headers: fileHeaders(head, { ...extra, "content-length": String(head.size) }) });
  }
  let object;
  try {
    object = await env.MEDIA.get(key, { range: request.headers, onlyIf: request.headers });
  } catch {
    return new Response(null, { status: 416, headers: CORS });
  }
  if (!object) return fail(404, "Resource not found");
  const headers = fileHeaders(object, extra);
  if (!object.body) return new Response(null, { status: 304, headers });
  if (request.headers.has("range") && object.range) {
    const { offset = 0, length = object.size - offset, suffix } = object.range;
    const start = suffix === undefined ? offset : Math.max(0, object.size - suffix);
    const count = suffix === undefined ? length : object.size - start;
    headers.set("content-range", `bytes ${start}-${start + count - 1}/${object.size}`);
    headers.set("content-length", String(count));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("content-length", String(object.size));
  return new Response(object.body, { headers });
}

const PLACEHOLDER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"><path fill="#ebe5da" d="M0 0h800v600H0z"/><circle cx="470" cy="235" r="28" fill="#cfc6b6"/><path fill="#cfc6b6" d="M270 390l100-140 62 84 34-42 74 98z"/></svg>`;

/** Still a 404, but a page's <img> draws the body: a quiet picture instead of a broken icon. */
function missingPhoto(request) {
  if (!/^image\//.test(request.headers.get("accept") || "")) return fail(404, "Resource not found");
  return new Response(request.method === "HEAD" ? null : PLACEHOLDER, {
    status: 404,
    headers: { ...CORS, "content-type": "image/svg+xml", "cache-control": "public, max-age=60", vary: "Accept", "x-content-type-options": "nosniff" },
  });
}

async function deliver(request, env, url) {
  const asset = parseDelivery(url.pathname);
  if (!asset) return fail(404, "Resource not found");
  const variant = asset.type === "image" ? planVariant(asset, request.headers.get("accept") || "") : null;
  const vary = asset.transforms.f === "auto" ? { vary: "Accept" } : {};
  if (!variant) return serveOriginal(request, env, asset.key, vary);

  // Each size is made once and kept in R2, so the monthly resize allowance is spent on new
  // photos only, never on visits.
  const variantKey = `_variants/${asset.key}/${variant.name}`;
  const saved = await env.MEDIA.get(variantKey);
  if (saved) return new Response(request.method === "HEAD" ? null : saved.body, { headers: fileHeaders(saved, vary) });

  const original = await env.MEDIA.get(asset.key);
  if (!original) return missingPhoto(request);
  try {
    const input = env.IMAGES.input(original.body);
    const sized = variant.width ? input.transform({ width: variant.width, fit: "scale-down" }) : input;
    const result = await sized.output({ format: variant.contentType, quality: variant.quality });
    const bytes = await result.response().arrayBuffer();
    if (!bytes.byteLength) throw new Error("empty result");
    const stored = await env.MEDIA.put(variantKey, bytes, { httpMetadata: { contentType: variant.contentType } });
    return new Response(request.method === "HEAD" ? null : bytes, { headers: fileHeaders(stored, vary) });
  } catch (error) {
    // Allowance used up or an odd file: the full-size photo beats a broken one. Cached briefly, so
    // the small version is tried again later.
    console.error("resize failed", asset.key, variant.name, error?.message);
    return serveOriginal(request, env, asset.key, { ...vary, "cache-control": "public, max-age=600" });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === "/health") return json({ ok: true });
    try {
      const api = url.pathname.match(/^\/v1_1\/([a-z0-9-]+)\/(image|video|raw|auto)\/(upload|destroy|download)$/);
      if (api) {
        const [, cloud, type, action] = api;
        if (request.method === "POST" && action === "destroy" && type !== "auto") return await destroy(request, env, cloud, type);
        if (request.method === "GET" && action === "download" && type !== "auto") return await download(env, url, cloud, type);
        if (request.method === "POST" && action === "upload") return await upload(request, env, url, cloud, type);
        if (request.method === "PUT" && action === "upload" && type === "video") return await uploadStream(request, env, url, cloud);
        return fail(405, "Method not allowed");
      }
      if (request.method !== "GET" && request.method !== "HEAD") return fail(405, "Method not allowed");
      return await deliver(request, env, url);
    } catch (error) {
      console.error(error);
      return fail(500, "Internal error");
    }
  },
};
