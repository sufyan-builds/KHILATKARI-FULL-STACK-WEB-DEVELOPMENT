import type React from "react";
import { LOCAL_MODEL_TO_CLOUDINARY } from "./mediaUrls";

export * from "./mediaUrls";

/**
 * Safe image error handler that clears `srcset` before applying fallback URLs:
 * Cloudinary model -> original local `/images/models/...` (if any) -> `/images/placeholder.jpg`.
 */
export function handleMediaImageError(
  e: React.SyntheticEvent<HTMLImageElement>,
  originalSrc?: string
): void {
  const target = e.currentTarget;
  // Clear srcset so the browser stops retrying the failed responsive candidate
  if (target.srcset) {
    target.removeAttribute("srcset");
    target.removeAttribute("sizes");
  }

  const trimmed = originalSrc?.trim() || "";
  const sourceKey = trimmed || target.getAttribute("src") || "";

  // Reset fallback progression whenever a reused <img> switches to a new source URL
  if (sourceKey && target.dataset.fallbackFor !== sourceKey) {
    target.dataset.fallbackFor = sourceKey;
    delete target.dataset.fallbackStage;
  }

  if (
    trimmed &&
    LOCAL_MODEL_TO_CLOUDINARY[trimmed] &&
    target.dataset.fallbackStage !== "local" &&
    target.dataset.fallbackStage !== "placeholder"
  ) {
    target.dataset.fallbackStage = "local";
    target.src = trimmed;
    return;
  }

  if (
    target.dataset.fallbackStage !== "placeholder" &&
    !target.src.endsWith("/images/placeholder.jpg")
  ) {
    target.dataset.fallbackStage = "placeholder";
    target.src = "/images/placeholder.jpg";
  }
}

/**
 * Validates and sanitizes external and internal CTA links.
 * Permits relative paths, https://, http://, mailto:, and tel: schemes.
 * Disallows javascript:, data:, or other untrusted protocols.
 */
export function sanitizeLinkUrl(url?: string, defaultFallback: string = "/"): string {
  if (!url) return defaultFallback;
  const trimmed = url.trim();
  const lower = trimmed.toLowerCase();

  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("file:") ||
    lower.startsWith("data:")
  ) {
    return defaultFallback;
  }

  if (
    trimmed.startsWith("/") ||
    lower.startsWith("https://") ||
    lower.startsWith("http://") ||
    lower.startsWith("mailto:") ||
    lower.startsWith("tel:") ||
    lower.startsWith("whatsapp:")
  ) {
    return trimmed;
  }

  return defaultFallback;
}
