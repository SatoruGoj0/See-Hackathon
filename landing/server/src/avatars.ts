// Checks an uploaded profile photo and removes its metadata.
//
// Only baseline/progressive JPEG is accepted. The app always sends one (it redraws the photo
// on a canvas), but the server can't trust that, so it parses the file itself:
// - the structure must be valid JPEG up to the image data;
// - APP1…APP15 and COM segments are dropped: they carry EXIF (camera, GPS location), XMP and comments;
// - width and height must be within LIMITS.avatarSide.
// Anything else is rejected rather than repaired.
import { LIMITS } from "../../shared/validation.ts";

const SOF = new Set([0xc0, 0xc1, 0xc2]); // baseline, extended, progressive

export function cleanJpeg(input: Uint8Array): Uint8Array | null {
  if (input.length < 4 || input.length > LIMITS.avatarBytes) return null;
  if (input[0] !== 0xff || input[1] !== 0xd8) return null;
  const last = input.length - 1;
  if (input[last - 1] !== 0xff || input[last] !== 0xd9) return null;

  const kept: Uint8Array[] = [input.subarray(0, 2)];
  let sawFrame = false;
  let i = 2;
  while (i + 4 <= input.length) {
    if (input[i] !== 0xff) return null;
    const marker = input[i + 1]!;
    if (marker === 0xff) { i++; continue; } // fill byte
    const length = (input[i + 2]! << 8) | input[i + 3]!;
    if (length < 2 || i + 2 + length > input.length) return null;
    const segment = input.subarray(i, i + 2 + length);

    if (marker === 0xda) {
      // Start of scan: the compressed image follows until the end of the file.
      if (!sawFrame) return null;
      kept.push(input.subarray(i));
      return concat(kept);
    }
    if (SOF.has(marker)) {
      if (length < 8) return null;
      const height = (input[i + 5]! << 8) | input[i + 6]!;
      const width = (input[i + 7]! << 8) | input[i + 8]!;
      if (!width || !height || width > LIMITS.avatarSide || height > LIMITS.avatarSide) return null;
      sawFrame = true;
    } else if (marker >= 0xc3 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return null; // lossless, hierarchical and arithmetic-coded JPEG: not needed, not accepted
    }

    const isMetadata = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!isMetadata) kept.push(segment);
    i += 2 + length;
  }
  return null;
}

function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
