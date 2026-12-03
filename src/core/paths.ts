import { lstat, realpath } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";

export const DIRS = ["sections", "snippets", "locales", "assets", "templates", "config"] as const;

const allowed: Record<string, string[]> = {
  sections: [".liquid", ".css", ".json"],
  snippets: [".liquid"],
  locales: [".json"],
  assets: [".css", ".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif", ".woff", ".woff2", ".ttf", ".otf", ".eot"],
  templates: [".json"],
  config: [".json"],
};

export const limits: Record<string, number> = {
  sections: 256 * 1024,
  snippets: 64 * 1024,
  locales: 256 * 1024,
  assets: 2 * 1024 * 1024,
  templates: 64 * 1024,
  config: 64 * 1024,
};

/** Restrict local theme paths to supported, non-hidden files directly in allowed folders. */
export function safeRelative(path: string): string {
  if (!path || path.includes("\0") || path.includes("\\") || path.startsWith("/")) {
    throw new Error("Unsafe path");
  }
  if (/^[A-Za-z]:/.test(path)) {
    throw new Error("Unsafe path");
  }

  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.startsWith("."))) {
    throw new Error("Unsafe path");
  }
  if (!DIRS.includes(parts[0] as (typeof DIRS)[number]) || parts.length !== 2 ||
      (parts[0] === "templates" && !["index.json", "product.json"].includes(parts[1]))) {
    throw new Error("Path must be a supported file directly under sections/, snippets/, locales/, assets/, or templates/");
  }

  const extension = extname(parts[1]).toLowerCase();
  if (!allowed[parts[0]].includes(extension)) {
    throw new Error("Unsupported theme file extension");
  }
  return parts.join("/");
}

/** Check each existing path component with lstat before returning a pull destination. */
export async function assertSafeTarget(root: string, relativePath: string): Promise<string> {
  const safe = safeRelative(relativePath);
  const base = await realpath(root);
  const target = resolve(base, safe);
  if (!target.startsWith(base + sep)) {
    throw new Error("Path escapes project root");
  }

  let current = base;
  for (const part of safe.split("/")) {
    current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        throw new Error("Symlinks are not allowed");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }
  return target;
}

/** Match simple gitignore-style patterns used by .gitignore and .mycatalogignore. */
export function ignored(path: string, patterns: string[]): boolean {
  let result = false;
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern || pattern.startsWith("#")) {
      continue;
    }

    const negated = pattern.startsWith("!");
    const value = (negated ? pattern.slice(1) : pattern).replace(/^\//, "").replace(/\/$/, "");
    const escaped = value.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const matched = value.includes("*")
      ? new RegExp(`^${escaped.join(".*")}$`).test(path)
      : path === value || path.startsWith(`${value}/`) || path.split("/").at(-1) === value;
    if (matched) {
      result = !negated;
    }
  }
  return result;
}

/** Refuse unsupported files and enforce server-aligned byte limits before upload. */
export function validateUpload(path: string, size: number): void {
  const safe = safeRelative(path);
  const directory = safe.split("/")[0];
  if (size > limits[directory]) {
    throw new Error(`File exceeds size limit: ${safe}`);
  }
}
