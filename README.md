# @mycatalog/cli

`mycatalog` is a Node.js 22+ command line tool for developing MyCatalog themes.

## Install

```sh
npm install --global @mycatalog/cli
mycatalog login
```

Login uses the OAuth device flow. It displays a code and verification page, then asks before opening the browser. Use
`--open` to open the page immediately. Local development may use `--api-url http://localhost:3000
--insecure-localhost`; plain HTTP is limited to loopback hosts.

## Commands

- `mycatalog login [--api-url URL] [--insecure-localhost] [--open]` — authenticate with the device flow.
- `mycatalog logout` — revoke the active token and remove local credentials.
- `mycatalog whoami` — show the authenticated account.
- `mycatalog theme init [directory]` — create folders, an example section, a locale, project config, and ignore file.
- `mycatalog theme list` — list your themes.
- `mycatalog theme push [--version ID] [--yes]` — show an upload summary, then upload files to a draft version.
- `mycatalog theme pull [--version ID] [--force]` — download sections, snippets, and downloadable assets safely.
- `mycatalog theme dev [--store ID]` — push once, print the store preview URL, then push on file changes.
- `mycatalog theme preview --store ID` — print a preview URL for a store you own.
- `mycatalog theme check` — run local folder, JSON, markup, CSS animation, and size checks.
- `mycatalog --help`, `mycatalog theme --help`, `mycatalog --version` — show usage or version.

Set `themeId`, `versionId`, and optionally `storeId` in the project's `mycatalog.json`. The file contains identifiers
only and cannot change the API host that receives credentials. Global `--json` enables machine-readable output;
`--verbose` is reserved for safe diagnostics.

## Security

Credentials are stored in macOS Keychain or Linux Secret Service when available. Otherwise, they are stored in
`~/.config/mycatalog/tokens.json`, outside the project, with a 0600 file and 0700 directory. The CLI refuses fallback
credentials with wider permissions. Tokens are never command-line arguments or output. HTTPS is required except
explicitly enabled loopback development. Pull and push paths are limited to supported theme folders, extensions,
and size limits; dotfiles, ignored files, and symlinks are excluded. Server text is stripped of terminal controls.
The CLI has no telemetry and does not install or execute updates.
