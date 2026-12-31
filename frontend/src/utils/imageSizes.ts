// Makes the smaller copies of a photo in the admin's browser before upload.
// Free, needs no image service, and drops camera metadata (such as GPS position) from what visitors receive.
// The size names must match SIZES in cloudflare/src/media.ts.
const TARGETS = [
  { size: "w480", px: 480 },
  { size: "w960", px: 960 },
  { size: "w1600", px: 1600 },
  { size: "max", px: 2400 },
] as const;

export interface ImageCopy {
  size: string;
  blob: Blob;
}

export const isPhoto = (file: File) => /\.(jpe?g|png|webp|avif|heic|heif)$/i.test(file.name);

function encode(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, 0.82));
}

export async function makeImageCopies(file: File): Promise<ImageCopy[]> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file); // applies the camera's rotation
  } catch {
    const heic = /\.hei[cf]$/i.test(file.name);
    throw new Error(
      heic
        ? `This browser cannot open "${file.name}". Save the photo as JPG and upload it again, or upload from an iPhone or Safari.`
        : `"${file.name}" is not an image this browser can open. It may be damaged.`
    );
  }
  try {
    const copies: ImageCopy[] = [];
    for (const { size, px } of TARGETS) {
      if (size !== "max" && bitmap.width <= px) continue; // never enlarge; "max" always exists
      const scale = Math.min(1, px / (size === "max" ? Math.max(bitmap.width, bitmap.height) : bitmap.width));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("This browser cannot resize images.");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      let blob = await encode(canvas, "image/webp");
      if (blob?.type !== "image/webp") {
        // Safari cannot write WebP and would return PNG. JPEG has no transparency, so put white behind it.
        ctx.globalCompositeOperation = "destination-over";
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        blob = await encode(canvas, "image/jpeg");
      }
      if (!blob) throw new Error(`"${file.name}" could not be resized.`);
      copies.push({ size, blob });
    }
    return copies;
  } finally {
    bitmap.close();
  }
}
