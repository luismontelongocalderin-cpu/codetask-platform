import { ALLOWED_IMAGE_MIME_TYPES } from "@codetask/shared";

export const MAX_IMAGES_PER_JOB = Number(import.meta.env.VITE_MAX_IMAGES_PER_JOB || 10);
export const MAX_IMAGE_SIZE_MB = Number(import.meta.env.VITE_MAX_IMAGE_SIZE_MB || 10);
const COMPRESS_THRESHOLD_BYTES = 1.2 * 1024 * 1024; // 1.2 MB
const MAX_DIMENSION_PX = 2048;

export interface PreparedImage {
  id: string;
  file: File;
  previewUrl: string;
  originalSize: number;
  compressedSize: number;
  wasCompressed: boolean;
}

const ALLOWED_SET = new Set<string>(ALLOWED_IMAGE_MIME_TYPES);

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function validateImageFile(file: File): string | null {
  const mime = file.type.toLowerCase();
  if (mime && !ALLOWED_SET.has(mime)) {
    return `Formato no compatible (${mime}). Usa JPG, PNG, WebP o HEIC.`;
  }
  const maxBytes = MAX_IMAGE_SIZE_MB * 1024 * 1024;
  if (file.size > maxBytes * 2) {
    // Hard cap even before client-side compression
    return `La imagen "${file.name}" supera el límite máximo permitido.`;
  }
  return null;
}

function loadImageElement(blobUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("No se pudo decodificar la imagen seleccionada"));
    img.src = blobUrl;
  });
}

/**
 * Compresses large mobile camera photographs on-device while preserving high legibility
 * for code/exercise OCR and Gemini vision analysis.
 */
export async function prepareImageForUpload(file: File): Promise<PreparedImage> {
  const validationError = validateImageFile(file);
  if (validationError) {
    throw new Error(validationError);
  }

  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const rawPreviewUrl = URL.createObjectURL(file);

  // Skip canvas compression for HEIC (browser may not decode natively) or already small images
  if (
    file.size <= COMPRESS_THRESHOLD_BYTES ||
    file.type === "image/heic" ||
    file.type === "image/heif"
  ) {
    return {
      id,
      file,
      previewUrl: rawPreviewUrl,
      originalSize: file.size,
      compressedSize: file.size,
      wasCompressed: false,
    };
  }

  try {
    const img = await loadImageElement(rawPreviewUrl);
    const scale = Math.min(1, MAX_DIMENSION_PX / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas no disponible");
    }

    ctx.drawImage(img, 0, 0, width, height);

    const compressedBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.84)
    );

    if (!compressedBlob || compressedBlob.size >= file.size) {
      return {
        id,
        file,
        previewUrl: rawPreviewUrl,
        originalSize: file.size,
        compressedSize: file.size,
        wasCompressed: false,
      };
    }

    const baseName = file.name.replace(/\.[^.]+$/, "") || "ejercicio";
    const compressedFile = new File([compressedBlob], `${baseName}.jpg`, {
      type: "image/jpeg",
      lastModified: Date.now(),
    });

    if (compressedFile.size > MAX_IMAGE_SIZE_MB * 1024 * 1024) {
      URL.revokeObjectURL(rawPreviewUrl);
      throw new Error(`La imagen sigue superando el máximo de ${MAX_IMAGE_SIZE_MB} MB.`);
    }

    URL.revokeObjectURL(rawPreviewUrl);
    return {
      id,
      file: compressedFile,
      previewUrl: URL.createObjectURL(compressedFile),
      originalSize: file.size,
      compressedSize: compressedFile.size,
      wasCompressed: true,
    };
  } catch {
    // Graceful fallback: send original file if within limit
    if (file.size > MAX_IMAGE_SIZE_MB * 1024 * 1024) {
      URL.revokeObjectURL(rawPreviewUrl);
      throw new Error(`La imagen supera el máximo de ${MAX_IMAGE_SIZE_MB} MB.`);
    }
    return {
      id,
      file,
      previewUrl: rawPreviewUrl,
      originalSize: file.size,
      compressedSize: file.size,
      wasCompressed: false,
    };
  }
}
