import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { spawn } from "node:child_process";
import { apiBase } from "./api.js";
import { deleteTokens, loadTokens, saveTokens } from "./store.js";
import { clean } from "./output.js";

type DeviceCode = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval: number;
};

const SCOPES: Record<string, string> = { theme: "themes:write", plugin: "plugins:write", both: "themes:write plugins:write" };
const LABELS: Record<string, string> = { theme: "themes", plugin: "plugins", both: "themes and plugins" };

/** Map --for to the scope string the server accepts; only what the developer is building. */
export function loginScope(choice: string): string {
  const scope = SCOPES[choice];
  if (!scope) throw new Error("--for must be theme, plugin or both");
  return scope;
}

/** Ask what the developer is building; scripts without a terminal keep the old theme-only login. */
async function chooseTarget(): Promise<string> {
  if (!stdin.isTTY || !stdout.isTTY) return "theme";
  const readline = createInterface({ input: stdin, output: stdout });
  try {
    const answer = (await readline.question("What are you building?\n  1) Theme\n  2) Plugin\n  3) Both\nChoose [1-3]: ")).trim();
    const choice = { "1": "theme", "2": "plugin", "3": "both", theme: "theme", plugin: "plugin", both: "both" }[answer.toLowerCase()];
    if (!choice) throw new Error("Invalid choice. Run again, or pass --for theme|plugin|both.");
    return choice;
  } finally {
    readline.close();
  }
}

/** Run RFC 8628 device login and keep access and refresh credentials out of output. */
export async function login(url?: string, insecure = false, open = false, target?: string): Promise<void> {
  const base = apiBase(url, insecure);
  const choice = target ?? await chooseTarget();
  const scope = loginScope(choice);
  console.log(`Requesting access to your ${LABELS[choice]}.`);
  const response = await fetch(new URL("/api/cli/device/code", base), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: "mycatalog-cli", scope }),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error("Device login could not be started");
  }
  const device = await response.json() as DeviceCode;
  const verificationUrl = device.verification_uri_complete || device.verification_uri;
  console.log(`Code: ${clean(device.user_code)}\nOpen: ${clean(verificationUrl)}`);

  if (open || await confirmOpen()) {
    openBrowser(verificationUrl);
  }

  let interval = Math.max(1, Number(device.interval) || 5);
  const expiresAt = Date.now() + Number(device.expires_in) * 1_000;
  while (Date.now() < expiresAt) {
    await new Promise((resolve) => setTimeout(resolve, interval * 1_000));
    const tokenResponse = await fetch(new URL("/api/cli/device/token", base), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: device.device_code,
        client_id: "mycatalog-cli",
      }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (tokenResponse.ok) {
      const tokens = await tokenResponse.json() as {
        access_token: string;
        refresh_token: string;
        expires_in: number;
      };
      await saveTokens({
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        api_url: base,
        expires_at: Date.now() + tokens.expires_in * 1_000,
      });
      console.log("Logged in.");
      return;
    }

    const body = await tokenResponse.json().catch(() => ({})) as { error?: string };
    if (body.error === "authorization_pending") {
      continue;
    }
    if (body.error === "slow_down") {
      interval += 5;
      continue;
    }
    if (body.error === "expired_token") {
      throw new Error("Device code expired; run login again");
    }
    if (body.error === "access_denied") {
      throw new Error("Login was denied");
    }
    throw new Error("Device login failed");
  }
  throw new Error("Device code expired; run login again");
}

async function confirmOpen(): Promise<boolean> {
  if (!stdin.isTTY || !stdout.isTTY) {
    return false;
  }
  const readline = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await readline.question("Open this page in your browser? [y/N] ");
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    readline.close();
  }
}

function openBrowser(url: string): void {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(command, args, { detached: true, stdio: "ignore" }).unref();
}

/** Revoke the active server token and remove all local copies. */
export async function logout(): Promise<void> {
  const tokens = await loadTokens();
  try {
    if (tokens) {
      const response = await fetch(new URL("/api/cli/token/revoke", tokens.api_url), {
        method: "POST",
        headers: { authorization: `Bearer ${tokens.access_token}` },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok && response.status !== 401) {
        throw new Error("Token revocation failed");
      }
    }
  } finally {
    await deleteTokens();
  }
  console.log("Logged out.");
}
