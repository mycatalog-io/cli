import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export type ProjectConfig = {
  themeId?: string;
  versionId?: string;
  storeId?: string;
  pluginId?: string;
  pluginVersionId?: string;
};

const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);

/** Load identifiers only; project config never controls the credential destination host. */
export async function loadConfig(root = process.cwd()): Promise<ProjectConfig> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolve(root, "mycatalog.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw new Error("Could not read mycatalog.json");
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid mycatalog.json");
  }
  const input = raw as Record<string, unknown>;
  const config: ProjectConfig = {};
  for (const key of ["themeId", "versionId", "storeId", "pluginId", "pluginVersionId"] as const) {
    if (input[key] !== undefined && input[key] !== "") {
      if (!validId(input[key])) {
        throw new Error(`Invalid ${key} in mycatalog.json`);
      }
      config[key] = input[key];
    }
  }
  return config;
}

/** Save project identifiers with restrictive permissions; never persist credentials here. */
export async function saveConfig(value: ProjectConfig, root = process.cwd()): Promise<void> {
  await writeFile(resolve(root, "mycatalog.json"), `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
}
