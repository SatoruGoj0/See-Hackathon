// Prepares a profile photo in the browser: square crop from the centre, 512×512, JPEG.
// Redrawing on a canvas also drops the photo's metadata (camera, location) before upload.
const SIDE = 512;

/** A photo problem the person can fix; `code` picks the translated message. */
export class PhotoError extends Error {
  constructor(public code: "notImage" | "cantOpen" | "cantProcess", message: string) {
    super(message);
  }
}

export async function squarePhoto(file: File): Promise<Blob> {
  if (!file.type.startsWith("image/")) throw new PhotoError("notImage", "Choose an image file");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new PhotoError("cantOpen", "This browser can't open that photo. Try a JPEG or PNG.");
  }
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = SIDE;
  canvas.height = SIDE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new PhotoError("cantProcess", "Couldn't process the photo");
  ctx.fillStyle = "#ffffff"; // transparent PNGs get a white background, not black
  ctx.fillRect(0, 0, SIDE, SIDE);
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, SIDE, SIDE);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new PhotoError("cantProcess", "Couldn't process the photo");
  return blob;
}
