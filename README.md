# @mycatalog/cli

`mycatalog` is a Node.js 22+ command line tool for developing MyCatalog themes and plugins.

## Install

Requires Node.js 22 or later (`node --version`).

```sh
npm install -g @mycatalog/cli     # -g is required: it puts the `mycatalog` command on your PATH
mycatalog --version
```

> **Do not** use `npm i @mycatalog/cli` (without `-g`) to get the command. That only adds the package to the current
> folder's `node_modules`, and your shell will say `command not found: mycatalog`.

No install at all? Run any command with `npx`:

```sh
npx @mycatalog/cli login
npx @mycatalog/cli theme dev
```

### `command not found: mycatalog`

1. Install globally: `npm install -g @mycatalog/cli`.
2. Still missing? Your npm global folder is not on PATH. Run `npm config get prefix`; its `bin` folder (for example
   `/usr/local/bin` or `~/.npm-global/bin`) must be in your PATH. Add it to `~/.zshrc`, then open a new terminal:
   `export PATH="$(npm config get prefix)/bin:$PATH"`.
3. `EACCES` permission error on install: do not use `sudo`. Use a Node version manager (nvm, fnm) or set
   `npm config set prefix ~/.npm-global` and add `~/.npm-global/bin` to PATH.

## Quick start

```sh
mycatalog login                   # shows a code; approve it in your browser
mycatalog whoami                  # your account and store ids
mycatalog theme list              # your themes and version ids
mycatalog theme init my-theme     # or cd into an existing theme folder
cd my-theme                       # set themeId, versionId and storeId in mycatalog.json
mycatalog theme check             # same checks as the server
mycatalog theme dev               # upload, pick a store, print a preview link, re-upload on save
```

Login uses the OAuth device flow. It displays a code and verification page, then asks before opening the browser. Use
`--open` to open the page immediately. Local development may use `--api-url http://localhost:3000
--insecure-localhost`; plain HTTP is limited to loopback hosts.

## Update

```sh
npm install -g @mycatalog/cli@latest
```

The CLI tells you about a new version at most once a day; it never updates itself.

## Commands

- `mycatalog login [--for theme|plugin|both] [--api-url URL] [--insecure-localhost] [--open]` — authenticate with the device flow. `--for` sets what the login can manage; without it you are asked (non-interactive runs default to theme).
- `mycatalog logout` — revoke the active token and remove local credentials.
- `mycatalog whoami` — show the authenticated account.
- `mycatalog theme init [directory]` — create folders, an example section, a locale, project config, and ignore file.
- `mycatalog theme list` — list your themes.
- `mycatalog theme push [--version ID] [--yes]` — show an upload summary, then upload files to a draft version.
- `mycatalog theme pull [--version ID] [--force]` — download sections, snippets, and downloadable assets safely.
- `mycatalog theme dev [--store ID]` — push once, print the store preview URL, then push on file changes.
- `mycatalog theme preview --store ID` — print a preview URL for a store you own.
- `mycatalog theme check` — run local folder, JSON, markup, CSS animation, and size checks.
- Project layouts live in `templates/index.json` and `templates/product.json`; push and dev upload them after sections.

Project files may include `templates/index.json` and `templates/product.json`; upload them with `theme push` or `theme dev` after their referenced section files.
- `mycatalog plugin init|check|create|list|push|version|dev|listing|submit` — build a plugin (sign in with `login --for plugin`). See the Plugin CLI page in the developer docs; the app secret is generated in the developer portal, never by the CLI.
- `mycatalog --help`, `mycatalog theme --help`, `mycatalog --version` — show usage or version.

Set `themeId`, `versionId`, and optionally `storeId` in the project's `mycatalog.json`. All three are IDs, never names or slugs: get `themeId`/`versionId` from `mycatalog theme list` and `storeId` from `mycatalog whoami` (a store slug like `my-store` returns "Not found"). The file contains identifiers
only and cannot change the API host that receives credentials. Global `--json` enables machine-readable output;
`--verbose` is reserved for safe diagnostics.

## Security

Credentials are stored in macOS Keychain or Linux Secret Service when available. Otherwise, they are stored in
`~/.config/mycatalog/tokens.json`, outside the project, with a 0600 file and 0700 directory. The CLI refuses fallback
credentials with wider permissions. Tokens are never command-line arguments or output. HTTPS is required except
explicitly enabled loopback development. Pull and push paths are limited to supported theme folders, extensions,
and size limits; dotfiles, ignored files, and symlinks are excluded. Server text is stripped of terminal controls.
The CLI has no telemetry and does not install or execute updates.
