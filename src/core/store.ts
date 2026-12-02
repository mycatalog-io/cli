import { chmod, lstat, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

export type Tokens = {
  access_token: string;
  refresh_token: string;
  api_url: string;
  expires_at: number;
};

/**
 * `MYCATALOG_TOKEN_STORE=file` forces the private 0600 file store: for machines without a working keychain and for
 * tests, which must never write fake credentials into the user's real keychain.
 */
function useOsStore(): boolean {
  return process.env.MYCATALOG_TOKEN_STORE !== "file";
}

function paths(): { directory: string; tokenFile: string } {
  const directory = join(
    process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
    "mycatalog",
  );
  return { directory, tokenFile: join(directory, "tokens.json") };
}

function run(bin: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: "pipe" });
    let output = "";
    child.stdout.on("data", (data: Buffer) => (output += data.toString()));
    child.on("error", () => reject(new Error("Credential store unavailable")));
    child.on("close", (code) => {
      if (code === 0) {
        resolve(output);
      } else {
        reject(new Error("Credential store unavailable"));
      }
    });
    child.stdin.end(input);
  });
}

async function keychainRead(): Promise<Tokens | null> {
  try {
    const value = await run("security", [
      "find-generic-password",
      "-s",
      "mycatalog-cli",
      "-a",
      process.env.USER || "user",
      "-w",
    ]);
    return JSON.parse(value) as Tokens;
  } catch {
    return null;
  }
}

async function secretServiceRead(): Promise<Tokens | null> {
  try {
    const value = await run("secret-tool", [
      "lookup",
      "service",
      "mycatalog-cli",
      "account",
      process.env.USER || "user",
    ]);
    return JSON.parse(value) as Tokens;
  } catch {
    return null;
  }
}

/** Save credentials to the OS store, falling back to a private file outside the project. */
export async function saveTokens(tokens: Tokens): Promise<void> {
  if (useOsStore() && process.platform === "darwin") {
    try {
      await run("security", [
        "add-generic-password",
        "-U",
        "-s",
        "mycatalog-cli",
        "-a",
        process.env.USER || "user",
        "-w",
        JSON.stringify(tokens),
      ]);
      return;
    } catch {
      // Fall through to the private file store if Keychain is unavailable.
    }
  }
  if (useOsStore() && process.platform === "linux") {
    try {
      await run(
        "secret-tool",
        ["store", "--label=MyCatalog CLI", "service", "mycatalog-cli", "account", process.env.USER || "user"],
        JSON.stringify(tokens),
      );
      return;
    } catch {
      // Fall through to the private file store if Secret Service is unavailable.
    }
  }

  const { directory, tokenFile } = paths();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  await writeFile(tokenFile, JSON.stringify(tokens), { mode: 0o600 });
  await chmod(tokenFile, 0o600);
}

/** Load credentials and refuse fallback files or directories with permissive modes. */
export async function loadTokens(): Promise<Tokens | null> {
  if (useOsStore() && process.platform === "darwin") {
    const value = await keychainRead();
    if (value) {
      return value;
    }
  }
  if (useOsStore() && process.platform === "linux") {
    const value = await secretServiceRead();
    if (value) {
      return value;
    }
  }

  const { directory, tokenFile } = paths();
  try {
    const directoryInfo = await lstat(directory);
    const fileInfo = await lstat(tokenFile);
    if (directoryInfo.isSymbolicLink() || fileInfo.isSymbolicLink()) {
      throw new Error("Token store cannot be a symlink");
    }
    if ((directoryInfo.mode & 0o077) !== 0 || (fileInfo.mode & 0o077) !== 0) {
      throw new Error("Token file permissions are too wide; fix ~/.config/mycatalog permissions");
    }
    return JSON.parse(await readFile(tokenFile, "utf8")) as Tokens;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/** Revoke local credential copies from the available OS store and fallback file. */
export async function deleteTokens(): Promise<void> {
  if (useOsStore() && process.platform === "darwin") {
    try {
      await run("security", ["delete-generic-password", "-s", "mycatalog-cli", "-a", process.env.USER || "user"]);
    } catch {
      // The item may not exist.
    }
  }
  if (useOsStore() && process.platform === "linux") {
    try {
      await run("secret-tool", ["clear", "service", "mycatalog-cli", "account", process.env.USER || "user"]);
    } catch {
      // The item may not exist.
    }
  }
  const { tokenFile } = paths();
  try {
    await unlink(tokenFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}
