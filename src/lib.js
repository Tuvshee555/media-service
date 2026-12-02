const TYPES = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", pdf: "application/pdf",
};
export const contentTypeFor = (ext) => TYPES[ext] || "application/octet-stream";

/** What a file really is, from its first bytes. Null for anything we do not host. */
export function sniff(bytes) {
  const ascii = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { type: "image", ext: "jpg" };
  if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") return { type: "image", ext: "png" };
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return { type: "image", ext: "gif" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { type: "image", ext: "webp" };
  if (ascii(0, 5) === "%PDF-") return { type: "raw", ext: "pdf" };
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return { type: "video", ext: "webm" };
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (brand === "avif" || brand === "avis") return { type: "image", ext: "avif" };
    if (/^(heic|heix|hevc|mif1|msf1)$/.test(brand)) return null; // browsers cannot show HEIC
    return brand === "qt  " ? { type: "video", ext: "mov" } : { type: "video", ext: "mp4" };
  }
  return null;
}

/** Letters, digits, "_", "-", "." and "/" only, no empty or dot segments. Null when unusable. */
export function safePublicId(value) {
  const id = typeof value === "string" ? value.trim() : "";
  if (!id || id.length > 300 || !/^[A-Za-z0-9_./-]+$/.test(id)) return null;
  return id.split("/").some((part) => !part || /^\.+$/.test(part)) ? null : id;
}

const UNSIGNED = new Set(["file", "api_key", "signature", "resource_type", "cloud_name"]);

/** Cloudinary's scheme: sorted "name=value" joined by "&", plus the secret, as SHA-1 or SHA-256 hex. */
export async function sign(params, secret, algorithm = "SHA-1") {
  const text = Object.keys(params)
    .filter((name) => !UNSIGNED.has(name) && params[name] !== "")
    .sort()
    .map((name) => `${name}=${params[name]}`)
    .join("&");
  const digest = await crypto.subtle.digest(algorithm, new TextEncoder().encode(text + secret));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function signatureMatches(params, secret) {
  const given = String(params.signature || "").toLowerCase();
  if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(given)) return false;
  const expected = await sign(params, secret, given.length === 40 ? "SHA-1" : "SHA-256");
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return difference === 0;
}

const isTransform = (segment) => /^[a-z]{1,3}_[^,/]+(,[a-z]{1,3}_[^,/]+)*$/.test(segment);

/** "/<cloud>/image/upload/f_auto,w_640/v123/folder/pic.jpg" → storage key and transforms. */
export function parseDelivery(pathname) {
  let path;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const match = path.match(/^\/([a-z0-9-]+)\/(image|video|raw)\/upload\/(.+)$/);
  if (!match) return null;
  const [, cloud, type, rest] = match;
  let parts = rest.split("/");
  const transforms = {};
  const version = parts.findIndex((part) => /^v\d+$/.test(part));
  const apply = (segments) => {
    for (const segment of segments)
      for (const item of segment.split(",")) {
        const at = item.indexOf("_");
        transforms[item.slice(0, at)] ??= item.slice(at + 1);
      }
  };
  if (version >= 0 && parts.slice(0, version).every(isTransform)) {
    apply(parts.slice(0, version));
    parts = parts.slice(version + 1);
  } else {
    // Without a version a folder could look like a transform ("a_b"): require a known first option.
    while (parts.length > 1 && isTransform(parts[0]) && /^(f|q|w|h|c|dpr|g|ar|e)_/.test(parts[0])) apply([parts.shift()]);
  }
  const id = safePublicId(parts.join("/"));
  return id && { cloud, type, key: `${cloud}/${type}/upload/${id}`, ext: (id.match(/\.([A-Za-z0-9]+)$/)?.[1] || "").toLowerCase(), transforms };
}

/**
 * Only these widths are ever made, however many sizes a page asks for: next/image asks for up to
 * 16 per photo, and one resize per size per photo is what used up the old host's allowance.
 */
const WIDTHS = [400, 828, 1200, 1920];
const POSTER_WIDTH = 2160;

/** The stored variant that answers this request, or null when the original does. */
export function planVariant({ ext, transforms }, accept) {
  if (ext === "gif") return null; // would lose its animation
  const wanted = Number.parseInt(transforms.w, 10);
  if (!transforms.f && !wanted) return null;
  const width = wanted > 0 ? (WIDTHS.find((size) => size >= wanted) ?? POSTER_WIDTH) : null;

  let format;
  if (transforms.f === "jpg" || transforms.f === "jpeg") format = "jpg";
  else if (transforms.f === "png") format = "png";
  else if (transforms.f === "webp" || (transforms.f === "auto" && /image\/webp/.test(accept))) format = "webp";
  else if (transforms.f === "auto") format = ext === "png" ? "png" : "jpg";
  else format = ["png", "webp"].includes(ext) ? ext : "jpg";

  // A JPEG asked for as a JPEG at poster size or with no size is already the best copy.
  const isJpeg = ext === "jpg" || ext === "jpeg";
  if (format === "jpg" && isJpeg && (!width || width === POSTER_WIDTH)) return null;

  const sharp = !width || width === POSTER_WIDTH; // posters carry small text
  const quality = format === "webp" ? 78 : sharp ? 92 : 82;
  return { name: `${width ? `w${width}` : "full"}.${format}`, width, quality, contentType: contentTypeFor(format) };
}
