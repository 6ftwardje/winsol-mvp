import crypto from "node:crypto";
import path from "node:path";

export function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function cleanFileName(value = "bestand") {
  return path
    .basename(value)
    .replace(/[^\p{L}\p{N}._() -]+/gu, "_")
    .slice(0, 180);
}

export function normalizeWhitespace(value = "") {
  return String(value)
    .replace(/\u0000/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function withLineNumbers(value = "", maxLines = 1200) {
  return normalizeWhitespace(value)
    .split("\n")
    .slice(0, maxLines)
    .map((line, index) => `${index + 1}: ${line}`)
    .join("\n");
}

export function formatValue(value) {
  if (Array.isArray(value)) return value.join(" + ");
  if (value && typeof value === "object") {
    return Object.entries(value)
      .filter(([, item]) => item)
      .map(([key, item]) => `${key}: ${item}`)
      .join(" | ");
  }
  return String(value || "");
}

export function makeId(prefix = "id") {
  return `${prefix}-${crypto.randomUUID()}`;
}

export function sourceReference(document, quote, location = "") {
  return {
    documentId: document.id,
    fileName: document.fileName,
    location,
    quote: normalizeWhitespace(quote).slice(0, 500),
  };
}
