/**
 * Photos from a phone are big (several MB). Before queueing, each one is
 * redrawn at most PHOTO_MAX_SIDE pixels on its longest side as a JPEG:
 * small enough to send and fast for the small model, still sharp enough to
 * read handwriting.
 */
const PHOTO_MAX_SIDE = 1600;
const JPEG_QUALITY = 0.85;

async function decode(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; done: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bmp, width: bmp.width, height: bmp.height, done: () => bmp.close() };
    } catch {
      // Some formats (HEIC on some browsers) only decode through <img>.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, done: () => URL.revokeObjectURL(url) };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw new Error("That file is not a photo this browser can open", { cause: err });
  }
}

/** The photo as base64 JPEG (no "data:" prefix), shrunk to fit PHOTO_MAX_SIDE. */
export async function shrinkPhoto(file: Blob): Promise<string> {
  const img = await decode(file);
  try {
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not prepare the photo");
    ctx.fillStyle = "#fff"; // transparent PNGs: white paper, not black
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img.source, 0, 0, w, h);
    const dataUrl = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
    return dataUrl.slice(dataUrl.indexOf(",") + 1);
  } finally {
    img.done();
  }
}
