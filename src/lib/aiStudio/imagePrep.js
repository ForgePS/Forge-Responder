/**
 * Phone photos are often 4000+ px and several MB. Claude reads a page well at ~2000 px and
 * takes at most 5 MB per image, so photos are shrunk in the browser before upload. PDFs go
 * up as they are (up to 20 MB).
 */
export const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const MAX_EDGE = 2000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PDF_BYTES = 20 * 1024 * 1024;

function loadBitmap(file) {
  if (typeof createImageBitmap === "function") return createImageBitmap(file, { imageOrientation: "from-image" });
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That image couldn't be opened.")); };
    img.src = url;
  });
}

/** The file ready to upload (a File), or throws with a message a member can act on. */
export async function prepareCaptureFile(file) {
  if (!file) throw new Error("Choose a photo or PDF.");
  if (!ACCEPTED_TYPES.includes(file.type)) throw new Error("Use a JPG, PNG or WebP photo, or a PDF. (iPhone HEIC photos: set the camera to \"Most Compatible\" or share as JPG.)");
  if (file.type === "application/pdf") {
    if (file.size > MAX_PDF_BYTES) throw new Error("PDFs can be up to 20 MB.");
    return file;
  }
  const bitmap = await loadBitmap(file);
  const width = bitmap.width;
  const height = bitmap.height;
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  if (scale === 1 && file.size <= MAX_IMAGE_BYTES * 0.8) return file;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new Error("That image couldn't be prepared for upload.");
  if (blob.size > MAX_IMAGE_BYTES) throw new Error("That photo is too large even after shrinking it. Try a closer photo of just the page.");
  const name = String(file.name || "capture").replace(/\.[^.]+$/, "") || "capture";
  return new File([blob], `${name}.jpg`, { type: "image/jpeg" });
}
