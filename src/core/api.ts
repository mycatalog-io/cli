import { loadTokens, saveTokens, type Tokens } from "./store.js";
import { clean, redact } from "./output.js";

/** Validate API hosts before credentials can be sent to them. */
export function apiBase(input?: string, insecureLocalhost = false): string {
  const url = new URL(input || process.env.MYCATALOG_API_URL || "https://app.mycatalog.io");
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(insecureLocalhost && url.protocol === "http:" && loopback)) {
    throw new Error("API URL must use HTTPS (localhost requires --insecure-localhost)");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("API URL cannot contain credentials, query, or fragment");
  }
  return url.origin;
}

type RequestOptions = RequestInit & { retryAuth?: boolean };

export class Api {
  constructor(private tokens: Tokens | null, private base: string) {}

  /** Load the fixed API host and credentials from the user credential store. */
  static async fromStore(): Promise<Api> {
    const tokens = await loadTokens();
    if (!tokens) {
      throw new Error("Not logged in. Run mycatalog login.");
    }
    return new Api(tokens, apiBase(tokens.api_url, tokens.api_url.startsWith("http://")));
  }

  /** Make authenticated requests with bounded retries and one refresh attempt. */
  async request(path: string, options: RequestOptions = {}): Promise<any> {
    const { retryAuth = true, ...init } = options;
    let response: Response;
    for (let attempt = 0; ; attempt += 1) {
      const headers = new Headers(init.headers);
      headers.set("accept", "application/json");
      if (this.tokens) {
        headers.set("authorization", `Bearer ${this.tokens.access_token}`);
      }
      response = await fetch(new URL(path, this.base), {
        ...init,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
      if ((response.status === 429 || response.status >= 500) && attempt < 3) {
        const retryAfter = Number(response.headers.get("retry-after"));
        const delay = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(5_000, retryAfter * 1_000)
          : Math.min(5_000, 250 * 2 ** attempt);
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
      break;
    }

    if (response.status === 401 && this.tokens && retryAuth) {
      await this.refresh();
      return this.request(path, { ...init, retryAuth: false });
    }
    if (!response.ok) {
      let message = `Request failed (${response.status})`;
      try {
        const body = await response.json() as { error?: unknown };
        if (typeof body.error === "string") {
          message = clean(body.error);
        }
      } catch {
        // Keep the generic status message for non-JSON errors.
      }
      throw new Error(redact(message));
    }
    if (response.status === 204) {
      return null;
    }
    return response.json();
  }

  /** Rotate and persist credentials after an unauthorized request. */
  async refresh(): Promise<void> {
    if (!this.tokens) {
      throw new Error("Not logged in");
    }
    const response = await fetch(new URL("/api/cli/token/refresh", this.base), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refresh_token: this.tokens.refresh_token }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error("Session expired; run mycatalog login again");
    }
    const body = await response.json() as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    };
    this.tokens = {
      ...this.tokens,
      access_token: body.access_token,
      refresh_token: body.refresh_token,
      expires_at: Date.now() + body.expires_in * 1_000,
    };
    await saveTokens(this.tokens);
  }

  get baseUrl(): string {
    return this.base;
  }
}
