#!/usr/bin/env node
import { parseArgs } from "node:util";
import { login, logout } from "./core/auth.js";
import { Api } from "./core/api.js";
import * as theme from "./commands/theme/index.js";
import { print, redact } from "./core/output.js";
import { checkForUpdate } from "./core/update.js";

const VERSION = "0.1.14";

const HELP = `mycatalog <command>

Commands:
  login [--api-url URL] [--insecure-localhost] [--open]
  logout
  whoami
  theme init [directory]
  theme create <name>
  theme list
  theme version <x.y.z> [--from VERSION_ID]
  theme listing [--dry-run]
  theme submit [--version ID] [--changelog TEXT]
  theme push [--version ID] [--yes]
  theme pull [--version ID] [--force]
  theme dev [--store ID]
  theme preview --store ID
  theme check

Global options: --help --version --json --verbose`;

const THEME_HELP = `mycatalog theme <command>

Commands:
  init [directory]
  create <name>
  list
  version <x.y.z> [--from VERSION_ID]
  listing [--dry-run]
  submit [--version ID] [--changelog TEXT]
  push [--version ID] [--yes]
  pull [--version ID] [--force]
  dev [--store ID]
  preview --store ID
  check`;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "theme" && args.includes("--help")) {
    console.log(THEME_HELP);
    return;
  }
  if (!args.length || args.includes("--help")) {
    console.log(HELP);
    return;
  }
  if (args[0] === "--version") {
    console.log(VERSION);
    return;
  }

  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: false,
    options: {
      "api-url": { type: "string" },
      "insecure-localhost": { type: "boolean" },
      open: { type: "boolean" },
      yes: { type: "boolean" },
      "dry-run": { type: "boolean" },
      force: { type: "boolean" },
      version: { type: "string" },
      from: { type: "string" },
      changelog: { type: "string" },
      store: { type: "string" },
      json: { type: "boolean" },
      verbose: { type: "boolean" },
    },
  });
  const [command, subcommand, ...rest] = positionals;
  const json = values.json === true;

  if (command === "login") {
    await login(
      typeof values["api-url"] === "string" ? values["api-url"] : undefined,
      values["insecure-localhost"] === true,
      values.open === true,
    );
    return;
  }
  if (command === "logout") {
    await logout();
    return;
  }
  if (command === "whoami") {
    print(await (await Api.fromStore()).request("/api/cli/me"), json);
    return;
  }
  if (command === "theme") {
    if (subcommand === "create") {
      await theme.create(rest.join(" "));
      return;
    }
    if (subcommand === "version") {
      await theme.version(rest[0], typeof values.from === "string" ? values.from : undefined);
      return;
    }
    if (subcommand === "listing") {
      await theme.listing(values["dry-run"] === true);
      return;
    }
    if (subcommand === "submit") {
      await theme.submit(typeof values.version === "string" ? values.version : undefined, typeof values.changelog === "string" ? values.changelog : undefined);
      return;
    }
    if (subcommand === "init") {
      await theme.init(rest[0]);
      return;
    }
    if (subcommand === "check") {
      await theme.check();
      return;
    }
    if (subcommand === "push") {
      await theme.push(typeof values.version === "string" ? values.version : undefined, values.yes === true);
      return;
    }
    if (subcommand === "pull") {
      await theme.pull(typeof values.version === "string" ? values.version : undefined, values.force === true);
      return;
    }
    if (subcommand === "list") {
      await theme.list();
      return;
    }
    if (subcommand === "preview") {
      await theme.preview(typeof values.store === "string" ? values.store : undefined);
      return;
    }
    if (subcommand === "dev") {
      await theme.dev(typeof values.store === "string" ? values.store : undefined);
      return;
    }
  }
  throw new Error(`Unknown command: ${command || ""} ${subcommand || ""}`);
}

main()
  .then(() => (process.argv.includes("--json") ? undefined : checkForUpdate(VERSION)))
  .catch((error: unknown) => {
  const message = error instanceof Error ? error.message : error;
  console.error(redact(message));
  process.exitCode = 1;
});
