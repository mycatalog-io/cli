/** Remove terminal control bytes before displaying text supplied by the service. */
export function clean(value: unknown): string {
  return String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "");
}

const TOKEN = new RegExp(
  [
    "\\bmc_[A-Za-z0-9_-]{12,}",
    "\\b[A-Za-z0-9_-]{32,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}",
    "\\b(?:access|refresh)[_-]?token[\"']?\\s*[:=]\\s*[\"']?",
  ].map((part) => `(?:${part})`).join("|") + "[^\\s\"',}]*",
  "gi",
);

/** Redact token-shaped strings before errors or diagnostic output can expose them. */
export function redact(value: unknown): string {
  return clean(value).replace(TOKEN, "[REDACTED]");
}

/** Print JSON for automation or safe plain text for interactive use. */
export function print(value: unknown, json = false): void {
  const text = json ? JSON.stringify(value) : clean(typeof value === "string" ? value : JSON.stringify(value, null, 2));
  console.log(redact(text));
}
