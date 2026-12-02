import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { clean } from "./output.js";

const DAY = 24 * 60 * 60 * 1000;

/** True when `latest` is a strictly newer x.y.z than `current`. */
export function isNewer(latest: string, current: string): boolean {
  const parse = (v: string) => /^\d+\.\d+\.\d+$/.test(v) ? v.split(".").map(Number) : null;
  const a = parse(latest);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

/** Print a notice at most once a day. Only reads the registry; never installs or runs anything. */
export async function checkForUpdate(current: string): Promise<void> {
  if (process.env.MYCATALOG_NO_UPDATE_CHECK === "1" || process.env.CI || !process.stderr.isTTY) return;
  const directory = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "mycatalog");
  const stamp = join(directory, "update-check");
  try {
    const last = Number(await readFile(stamp, "utf8").catch(() => "0"));
    if (Date.now() - last < DAY) return;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(stamp, String(Date.now()), { mode: 0o600 });
    const response = await fetch("https://registry.npmjs.org/@mycatalog/cli/latest", {
      redirect: "error",
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return;
    const { version } = (await response.json()) as { version?: unknown };
    if (typeof version === "string" && isNewer(version, current)) {
      console.error(clean(`Update available: ${current} → ${version}. Run: npm install -g @mycatalog/cli`));
    }
  } catch {
    // Best effort: an update check must never break a command.
  }
}
