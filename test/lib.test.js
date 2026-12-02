import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { parseDelivery, planVariant, safePublicId, sign, signatureMatches, sniff } from "../src/lib.js";

const bytes = (text) => new TextEncoder().encode(text);

test("signatures match what our projects compute today (SHA-1 and SHA-256)", async () => {
  const params = { folder: "uudam/trips", timestamp: "1700000000", api_key: "k" };
  for (const [algorithm, name] of [["sha1", "SHA-1"], ["sha256", "SHA-256"]]) {
    const expected = createHash(algorithm).update("folder=uudam/trips&timestamp=1700000000secret").digest("hex");
    assert.equal(await sign(params, "secret", name), expected);
    assert.equal(await signatureMatches({ ...params, signature: expected }, "secret"), true);
    assert.equal(await signatureMatches({ ...params, folder: "other", signature: expected }, "secret"), false);
    assert.equal(await signatureMatches({ ...params, signature: expected }, "wrong"), false);
  }
  assert.equal(await signatureMatches(params, "secret"), false);
});

test("a delivery URL gives the same file with or without a version or transforms", () => {
  const key = "dbz/image/upload/uudam/trips/pic.jpg";
  for (const path of ["v123/uudam/trips/pic.jpg", "uudam/trips/pic.jpg", "f_auto,q_75,w_640,c_limit/v123/uudam/trips/pic.jpg", "f_auto,w_384/c_fill,w_800/v1/uudam/trips/pic.jpg", "f_jpg,q_100/uudam/trips/pic.jpg"])
    assert.equal(parseDelivery(`/dbz/image/upload/${path}`)?.key, key, path);
  assert.equal(parseDelivery("/dbz/image/upload/f_auto,w_384/c_fill,w_800/v1/a.jpg").transforms.w, "384");
});

test("paths that escape the bucket layout or reach stored variants are refused", () => {
  for (const path of ["/dbz/image/upload/../../x.jpg", "/dbz/image/upload/%2e%2e/x.jpg", "/_variants/dbz/image/upload/a.jpg/w400.webp", "/dbz/image/authenticated/a.jpg", "/dbz/image/upload/%E0%A4%A", "/dbz/image/upload/v1/"])
    assert.equal(parseDelivery(path), null, path);
  assert.equal(safePublicId("a//b"), null);
  assert.equal(safePublicId("a/../b"), null);
});

test("every requested width snaps to a few stored sizes", () => {
  const widths = [16, 32, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840];
  const names = new Set(widths.map((w) => planVariant({ ext: "jpg", transforms: { f: "auto", w: String(w) } }, "image/avif,image/webp").name));
  assert.deepEqual([...names], ["w400.webp", "w828.webp", "w1200.webp", "w1920.webp", "w2160.webp"]);
});

test("Messenger posters stay full quality JPEG; GIFs and plain URLs are served as they are", () => {
  const poster = { f: "jpg", q: "100", c: "limit", w: "2160", h: "8192" };
  assert.equal(planVariant({ ext: "jpg", transforms: poster }, ""), null);
  assert.equal(planVariant({ ext: "png", transforms: poster }, "").name, "w2160.jpg");
  assert.equal(planVariant({ ext: "png", transforms: { f: "jpg", q: "100" } }, "").name, "full.jpg");
  assert.equal(planVariant({ ext: "gif", transforms: { f: "auto", w: "400" } }, "image/webp"), null);
  assert.equal(planVariant({ ext: "jpg", transforms: {} }, "image/webp"), null);
  assert.equal(planVariant({ ext: "png", transforms: { f: "auto", w: "400" } }, "").name, "w400.png");
});

test("file types come from the bytes, and HTML, SVG and HEIC are refused", () => {
  assert.equal(sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])).ext, "jpg");
  assert.equal(sniff(bytes("RIFF0000WEBPVP8 ")).ext, "webp");
  assert.equal(sniff(bytes("%PDF-1.7")).type, "raw");
  assert.equal(sniff(bytes("0000ftypisom")).type, "video");
  for (const text of ["<html><script>", "<svg xmlns=", "0000ftypheic", ""]) assert.equal(sniff(bytes(text)), null, text);
});
