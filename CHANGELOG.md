# Changelog

## 0.1.18

- Add plugin commands: `plugin init` (a starter with no dependencies, signed admin launch and webhooks, tests, Dockerfile), `plugin check`, `plugin create`, `plugin list`, `plugin push`, `plugin version`, `plugin dev` (installs the draft on your own store and prints admin and storefront links), `plugin listing` and `plugin submit`.
- `login --for theme|plugin|both` sets what the login can manage. Without it, `login` asks; non-interactive runs default to theme. Plugin commands need a login with plugin access.
- `whoami` shows the access your login has.
- Theme commands are unchanged.

## 0.1.17

- `theme push` prints warnings returned by the server for snippets too, for example a buy box with option buttons but no variant markers, or an Add button with `data-mc-buy-popup` inside a `data-mc-buy-choose` box.

## 0.1.16

- `theme check` warns when `sections/product.liquid` has no `<div data-mc-buy-box></div>` (products with minimum or step quantities, bulk discounts, line-item fields or local delivery would use the built-in page).
- `theme push` prints warnings returned by the server for each section.
- `theme init` adds a starter `sections/product.liquid` that includes the buy-box slot.

## 0.1.15

- `theme push` uploads a section's default motion from `sections/<handle>.motion.json` (for example `{ "preset": "fade-up" }`); `theme pull` writes it back and `theme check` validates it. A changed motion file re-uploads only its section.

## 0.1.14

- Add `theme create <name>`: creates the theme and its 1.0.0 draft and saves both IDs in `mycatalog.json`, so a new theme no longer needs the developer portal. A failed draft can be retried without creating a second theme.
- `theme push` and other commands now say how to get IDs when `mycatalog.json` has none.

## 0.1.13

- Add `theme listing` (with `--dry-run`): saves `listing/listing.json` and replaces the banner and screenshots, validated locally with the marketplace rules.
- `theme submit` sends the first marketplace review request for unapproved themes after listing completeness checks; approved themes still submit a version.
- `theme init` adds a starter `listing/listing.json`; `theme check` warns about an incomplete listing.
- Fix: empty `versionId`/`storeId` written by `theme init` no longer fail every command.
- Listing images must be regular files up to 10 MB; links and oversized files are refused before reading.

## 0.1.12

- Accept portable `@plugin` entries in home and product layouts; validate names, settings, identifier restrictions and the ten-entry limit.
- Check product layouts contain exactly one `@main`, allowing plugin entries before it.

## 0.1.11

- Support the reserved cart page template, audited cart hooks, and local contract warnings.
- `theme pull` works in a fresh folder (creates `snippets/`, `locales/`, `assets/` as needed).

## 0.1.10

- Create draft versions with `theme version` and submit them with `theme submit`.
- Keep the project version ID in sync after creating a draft.

## 0.1.9

- `theme check` warns when a `text`/`textarea` setting looks like a product, collection or category ID (e.g. `product_id`, a label with "ID"); use the `product`, `collection` or `category` picker instead.
- `theme check` warns when `templates/*.json` stores product, collection or category picks; those IDs belong to your store and are removed on install, so leave picks empty.

## 0.1.8

- `theme push` uploads `config/settings_schema.json` (theme-wide settings, including the notification `toast_*` settings). Other files in `config/` are refused.

## 0.1.7

- Layouts: a section entry may set `"width": "full"` or `"container"` (default container).
- `theme check` now requires every layout block to have a string `id` (the server already did).

## 0.1.6

- Fix: `theme push` now uploads `snippets/`, `locales/` and `assets/` (earlier versions uploaded only `sections/`, so themes lost their snippets).

## 0.1.5

- Page layouts: `templates/index.json` (home) and `templates/product.json` (product page) are uploaded by `theme push`/`theme dev`, downloaded by `theme pull`, and validated by `theme check`.
- `theme init` adds an example home layout.

## 0.1.4

- `theme preview` "Not found" now explains the fix: `storeId` must be a store ID from `mycatalog whoami` (not a slug), and theme/version IDs must come from `mycatalog theme list`.
- README: all `mycatalog.json` values are IDs, never names or slugs.

## 0.1.3

- `theme preview` and `theme dev` ask which store to use when none is set: pick from your stores by name and ID (one store is used automatically).
- `whoami` lists your stores with their IDs.
- Clearer install steps and `command not found` help in the README.

## 0.1.2

- `theme check` validates section schemas and locales like the server.

## 0.1.1

- Published from GitHub Actions with npm Trusted Publishing and provenance.
- Theme locales upload; `theme dev` uploads only changed files; readable command output.

## 0.1.0

- Initial theme CLI, device authentication, safe file handling, and local checks.
