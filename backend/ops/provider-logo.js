export const MAX_PROVIDER_LOGO_BYTES = 512 * 1024;
const MAX_SIDE = 2048;
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2]);
const dimensionsOK = (width, height) => width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE;

function isPng(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR" ||
      !dimensionsOK(bytes.readUInt32BE(16), bytes.readUInt32BE(20))) return false;
  let hasPixels = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    const next = offset + length + 12;
    if (next > bytes.length || !/^[a-zA-Z]{4}$/.test(type)) return false;
    if (type === "IDAT" && length) hasPixels = true;
    if (type === "IEND") return hasPixels && !length && next === bytes.length;
    offset = next;
  }
  return false;
}

function isJpeg(bytes) {
  if (bytes.length < 20 || bytes.readUInt16BE() !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  let frame = false;
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (bytes[offset++] !== 0xff) return false;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (offset + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(offset);
    const next = offset + length;
    if (length < 2 || next > bytes.length - 2) return false;
    if (JPEG_SOF.has(marker)) {
      if (length < 8 || !dimensionsOK(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3))) return false;
      frame = true;
    }
    if (marker === 0xda) return frame && length >= 6 && next < bytes.length - 2;
    offset = next;
  }
  return false;
}

export function parseProviderLogo(upload) {
  const { contentType, base64 } = upload || {};
  const invalid = (message) => Object.assign(new Error(message), { statusCode: 400 });
  if (typeof base64 !== "string" || base64.length > 4 * Math.ceil(MAX_PROVIDER_LOGO_BYTES / 3)) {
    throw invalid("El logo no puede superar 512 KB.");
  }
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length || bytes.length > MAX_PROVIDER_LOGO_BYTES || bytes.toString("base64") !== base64) {
    throw invalid("El archivo del logo no es válido o supera 512 KB.");
  }
  if (!(contentType === "image/png" && isPng(bytes) || contentType === "image/jpeg" && isJpeg(bytes))) {
    throw invalid("Usá una imagen PNG o JPEG válida, de hasta 2048 × 2048 px.");
  }
  return { bytes, contentType };
}
