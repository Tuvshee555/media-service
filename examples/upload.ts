// Copy into a project (for example src/server/media.ts). Server only: the secret must never reach the browser.
// Needs MEDIA_ORIGIN, MEDIA_CLOUD, MEDIA_API_KEY and MEDIA_API_SECRET.
import { createHash } from "node:crypto";

function settings() {
  const { MEDIA_ORIGIN: origin, MEDIA_CLOUD: cloud, MEDIA_API_KEY: key, MEDIA_API_SECRET: secret } = process.env;
  if (!origin || !cloud || !key || !secret) throw new Error("Photo uploads are not configured (MEDIA_*)");
  return { origin, cloud, key, secret };
}

function signed(params: Record<string, string>) {
  const { key, secret } = settings();
  const all: Record<string, string> = { ...params, timestamp: String(Math.floor(Date.now() / 1000)) };
  const text = Object.keys(all).sort().map((name) => `${name}=${all[name]}`).join("&");
  return { ...all, api_key: key, signature: createHash("sha256").update(text + secret).digest("hex") };
}

/** Uploads a photo (JPG, PNG, WebP, GIF, AVIF up to 25 MB) and returns its public address. */
export async function uploadPhoto(file: Blob, folder: string): Promise<string> {
  const { origin, cloud } = settings();
  const form = new FormData();
  for (const [name, value] of Object.entries(signed({ folder }))) form.append(name, value);
  form.append("file", file);
  const response = await fetch(`${origin}/v1_1/${cloud}/image/upload`, { method: "POST", body: form });
  const body = (await response.json()) as { secure_url?: string; error?: { message?: string } };
  if (!response.ok || !body.secure_url) throw new Error(body.error?.message ?? `Upload failed (${response.status})`);
  return body.secure_url;
}

/**
 * For big files and videos: return this from an admin-only API route, and let the browser send the file
 * itself (a Vercel function takes at most 4.5 MB): fetch(url, { method: "PUT", body: file, headers: { "content-type": file.type } })
 */
export function videoUploadUrl(folder: string): string {
  const { origin, cloud } = settings();
  return `${origin}/v1_1/${cloud}/video/upload?${new URLSearchParams(signed({ folder }))}`;
}

/** The same photo, `width` pixels wide, in the smallest format the browser takes. Use this in pages. */
export function photoUrl(url: string, width: number): string {
  return url.replace("/image/upload/", `/image/upload/f_auto,w_${width}/`);
}
