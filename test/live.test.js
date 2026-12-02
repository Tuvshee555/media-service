// End-to-end checks against a running service. Needs MEDIA_ORIGIN, MEDIA_CLOUD, MEDIA_KEY, MEDIA_SECRET.
// Everything it uploads goes under "selftest/" and is deleted again.
import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";

import { sign } from "../src/lib.js";

const { MEDIA_ORIGIN: origin, MEDIA_CLOUD: cloud, MEDIA_KEY: key, MEDIA_SECRET: secret } = process.env;
const signed = async (params) => {
  const all = { timestamp: String(Math.floor(Date.now() / 1000)), ...params };
  return { ...all, api_key: key, signature: await sign(all, secret, "SHA-256") };
};
const post = async (action, params, file) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(params)) form.append(name, value);
  if (typeof file === "string") form.append("file", file);
  else if (file) form.append("file", new Blob([file]), "x");
  return fetch(`${origin}/v1_1/${cloud}/${action}`, { method: "POST", body: form });
};
const photo = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#3366aa" } }).jpeg().toBuffer();

test("photo: upload, resize, replace, delete", async () => {
  const response = await post("image/upload", await signed({ folder: "selftest", public_id: "photo" }), photo);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.width, 3000);

  const original = await fetch(body.secure_url);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), photo);

  const small = body.secure_url.replace("/upload/", "/upload/f_auto,q_75,w_384,c_limit/");
  for (const pass of ["made", "stored"]) {
    const resized = await fetch(small, { headers: { accept: "image/avif,image/webp,*/*" } });
    assert.equal(resized.headers.get("content-type"), "image/webp", pass);
    assert.match(resized.headers.get("cache-control"), /immutable/);
    assert.equal((await sharp(Buffer.from(await resized.arrayBuffer())).metadata()).width, 400);
  }
  const jpeg = await fetch(small, { headers: { accept: "image/jpeg" } });
  assert.equal(jpeg.headers.get("content-type"), "image/jpeg");
  await jpeg.arrayBuffer();

  const replacement = await sharp({ create: { width: 800, height: 800, channels: 3, background: "#aa3333" } }).jpeg().toBuffer();
  assert.equal((await post("image/upload", await signed({ folder: "selftest", public_id: "photo" }), replacement)).status, 200);
  const after = await sharp(Buffer.from(await (await fetch(small, { headers: { accept: "image/webp" } })).arrayBuffer())).metadata();
  assert.equal(after.height, 400, "the old small copy must not survive a replacement");

  const neighbour = await (await post("image/upload", await signed({ folder: "selftest", public_id: "photo2" }), photo)).json();
  assert.equal((await (await post("image/destroy", await signed({ public_id: "selftest/photo" }))).json()).result, "ok");
  assert.equal((await fetch(small)).status, 404);
  assert.equal((await fetch(neighbour.secure_url)).status, 200);
  await post("image/destroy", await signed({ public_id: "selftest/photo2" }));
});

test("video: streamed upload and range requests", async () => {
  const video = Buffer.concat([Buffer.from("\0\0\0\x18ftypisom"), Buffer.alloc(500_000, 7)]);
  const query = new URLSearchParams(await signed({ folder: "selftest", public_id: "clip" }));
  const response = await fetch(`${origin}/v1_1/${cloud}/video/upload?${query}`, { method: "PUT", body: video, headers: { "content-type": "video/mp4" } });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  const part = await fetch(body.secure_url, { headers: { range: "bytes=4-7" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 4-7/${video.length}`);
  assert.equal(await part.text(), "ftyp");
  const tail = await fetch(body.secure_url, { headers: { range: "bytes=-10" } });
  assert.equal((await tail.arrayBuffer()).byteLength, 10);
  await post("video/destroy", await signed({ public_id: "selftest/clip" }));
  assert.equal((await fetch(body.secure_url)).status, 404);
});

test("refused: bad signature, stale request, other tenant, HTML, private uploads", async () => {
  const good = await signed({ folder: "selftest" });
  assert.equal((await post("image/upload", { ...good, folder: "elsewhere" }, photo)).status, 401);
  assert.equal((await post("image/upload", await signed({ timestamp: "1700000000" }), photo)).status, 401);
  assert.equal((await post("image/upload", { ...good, api_key: "nope" }, photo)).status, 401);
  assert.equal((await post("image/upload", good, Buffer.from("<html><script>alert(1)</script>"))).status, 400);
  assert.equal((await post("image/upload", good, "https://example.com/a.jpg")).status, 400);
  assert.equal((await post("image/upload", await signed({ type: "authenticated" }), photo)).status, 400);
  assert.equal((await post("image/destroy", { public_id: "selftest/photo", timestamp: good.timestamp, api_key: key, signature: "0".repeat(64) })).status, 401);
});
