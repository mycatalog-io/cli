import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

// Mirrors the server rules (themeListingSchema, uploadThemeScreenshot, MAX_SCREENSHOTS).
export const CATEGORIES = ["BUSINESS", "ECOMMERCE", "PORTFOLIO", "BLOG", "RESTAURANT", "FASHION", "ELECTRONICS", "BEAUTY", "FITNESS", "EDUCATION", "OTHER"];
export const MAX_IMAGES = 8; // banner + screenshots
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

export type Listing = { description?: string; longDescription?: string; category: string; tags: string[] };
export type ListingImage = { name: string; type: string; bytes: Buffer };

export const STARTER_LISTING = `{
  "description": "",
  "longDescription": "",
  "category": "OTHER",
  "tags": []
}
`;

/** Returns every problem with a parsed listing.json (empty array = valid). */
export function listingErrors(input: unknown): string[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return ["listing.json must be a JSON object"];
  const v = input as Record<string, unknown>;
  const errors: string[] = [];
  for (const [key, max] of [["description", 240], ["longDescription", 4000]] as const) {
    if (v[key] === undefined) continue;
    if (typeof v[key] !== "string") errors.push(`${key} must be text`);
    else if ((v[key] as string).trim().length > max) errors.push(`${key} must be at most ${max} characters`);
  }
  if (typeof v.category !== "string" || !CATEGORIES.includes(v.category)) errors.push(`category must be one of: ${CATEGORIES.join(", ")}`);
  if (v.tags !== undefined) {
    if (!Array.isArray(v.tags) || v.tags.some((t) => typeof t !== "string" || !t.trim() || t.includes(","))) errors.push("tags must be a list of non-empty words without commas");
    else if (v.tags.length > 10) errors.push("tags can hold at most 10 entries");
    else if (v.tags.map((t) => t.trim()).join(", ").length > 200) errors.push("tags must be at most 200 characters in total");
  }
  return errors;
}

/** The body the listing PATCH route expects. */
export function listingBody(l: Listing) {
  return { description: l.description?.trim() ?? "", longDescription: l.longDescription?.trim() ?? "", category: l.category, tags: (l.tags ?? []).map((t) => t.trim()).join(", ") };
}

/** Same type/size/content checks the server applies, so errors show before any upload. */
export function imageErrors(name: string, bytes: Buffer, type: string): string[] {
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return [`${name}: must be between 1 byte and 10 MB`];
  const ok = type === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : type === "image/jpeg" ? bytes[0] === 0xff && bytes[1] === 0xd8
    : bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP";
  return ok ? [] : [`${name}: content does not match its file type`];
}

/** Reads banner.* then screenshot-1.*, screenshot-2.* … in number order. Banner becomes the cover (first image). */
export async function readListingFolder(dir: string): Promise<{ listing?: Listing; images: ListingImage[]; errors: string[] }> {
  const errors: string[] = [];
  let listing: Listing | undefined;
  try {
    const parsed = JSON.parse(await readFile(join(dir, "listing.json"), "utf8"));
    errors.push(...listingErrors(parsed).map((e) => `listing.json: ${e}`));
    if (!errors.length) listing = parsed;
  } catch (error) {
    errors.push((error as NodeJS.ErrnoException).code === "ENOENT" ? "listing/listing.json not found" : "listing/listing.json is not valid JSON");
  }
  const entries = await readdir(dir).catch(() => [] as string[]);
  const picked: { order: number; file: string }[] = [];
  const seen = new Set<number>();
  for (const file of entries.sort()) {
    const m = /^(banner|screenshot-([1-9]\d*))\.(png|jpe?g|webp)$/i.exec(file);
    if (!m) { if (/^(banner|screenshot)/i.test(file)) errors.push(`${file}: use banner.png|jpg|webp or screenshot-N.png|jpg|webp`); continue; }
    const order = m[2] ? Number(m[2]) : 0;
    if (seen.has(order)) { errors.push(`${file}: duplicate of another ${m[2] ? `screenshot-${order}` : "banner"} file`); continue; }
    seen.add(order);
    picked.push({ order, file });
  }
  picked.sort((a, b) => a.order - b.order);
  if (picked.length > MAX_IMAGES) errors.push(`A theme can have at most ${MAX_IMAGES} images (banner + screenshots), found ${picked.length}`);
  const images: ListingImage[] = [];
  for (const { file } of picked) {
    // Check before reading: a symlink or a huge file must not be pulled into memory.
    const info = await lstat(join(dir, file));
    if (!info.isFile()) { errors.push(`${file}: must be a regular file, not a link or folder`); continue; }
    if (!info.size || info.size > MAX_IMAGE_BYTES) { errors.push(`${file}: must be between 1 byte and 10 MB`); continue; }
    const bytes = await readFile(join(dir, file));
    const type = TYPES[file.split(".").pop()!.toLowerCase()];
    const bad = imageErrors(file, bytes, type);
    errors.push(...bad);
    if (!bad.length) images.push({ name: file, type, bytes });
  }
  return { listing, images, errors };
}

/** What a first publish request still needs, given the server's current listing. */
export function missingForReview(current: { description?: string | null; previewUrl?: string | null }): string[] {
  const missing: string[] = [];
  if (!current.description?.trim()) missing.push("description (listing/listing.json)");
  if (!current.previewUrl) missing.push("banner or screenshot image (listing/banner.png)");
  return missing;
}
