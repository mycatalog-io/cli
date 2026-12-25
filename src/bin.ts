#!/usr/bin/env node
import { parseArgs } from "node:util";
import { login, logout } from "./core/auth.js";
import { Api } from "./core/api.js";
import * as theme from "./commands/theme/index.js";
import * as plugin from "./commands/plugin/index.js";
import { print, redact } from "./core/output.js";
import { checkForUpdate } from "./core/update.js";

const VERSION = "0.1.18";

const HELP = `mycatalog <command>

Commands:
  login [--for theme|plugin|both] [--api-url URL] [--insecure-localhost] [--open]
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
  plugin init <directory>
  plugin check [--production]
  plugin create <name> --url URL
  plugin list
  plugin push --url URL [--yes]
  plugin version <x.y.z> --url URL [--changelog TEXT]
  plugin dev --url URL [--store ID] [--yes] [--confirm-price-write]
  plugin listing [--dry-run]
  plugin submit [--version ID]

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

const PLUGIN_HELP = `mycatalog plugin <command>

Commands:
  init <directory>          create a secure starter plugin
  check [--production]      validate manifest.json and the security baseline
  create <name> --url URL   register the plugin from manifest.json (saves IDs in mycatalog.json)
  list                      your plugins and versions
  push --url URL [--yes]    save manifest.json to the draft version (--yes confirms removed scopes)
  version <x.y.z> --url URL [--changelog TEXT]   start a new draft version
  dev --url URL [--store ID] [--yes] [--confirm-price-write]   push, install the draft on your store, print preview links
  listing [--dry-run]       upload listing/listing.json (only the fields in the file change)
  submit [--version ID]     submit the draft for review`;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "theme" && args.includes("--help")) {
    console.log(THEME_HELP);
    return;
  }
  if (args[0] === "plugin" && args.includes("--help")) {
    console.log(PLUGIN_HELP);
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
      production: { type: "boolean" },
      for: { type: "string" },
      url: { type: "string" },
      "confirm-price-write": { type: "boolean" },
    },
  });
  const [command, subcommand, ...rest] = positionals;
  const json = values.json === true;

  if (command === "login") {
    await login(
      typeof values["api-url"] === "string" ? values["api-url"] : undefined,
      values["insecure-localhost"] === true,
      values.open === true,
      typeof values.for === "string" ? values.for : undefined,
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
  if (command === "plugin") {
    if (subcommand === "init") {
      await plugin.init(rest[0]);
      return;
    }
    if (subcommand === "check") {
      await plugin.check(values.production === true, json);
      return;
    }
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    if (subcommand === "create") return plugin.create(rest.join(" "), values.url);
    if (subcommand === "list") return plugin.list(json);
    if (subcommand === "push") return plugin.push(values.url, values.yes === true);
    if (subcommand === "version") return plugin.version(rest[0], values.url, str(values.changelog));
    if (subcommand === "dev") return plugin.dev(values.url, str(values.store), values.yes === true, json, values["confirm-price-write"] === true);
    if (subcommand === "listing") return plugin.listing(values["dry-run"] === true);
    if (subcommand === "submit") return plugin.submit(str(values.version));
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
