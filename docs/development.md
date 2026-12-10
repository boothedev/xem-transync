# Development

## Tests

Tests use Vitest and live next to the code as `src/**/*.test.ts`. The shared `tests/setup.ts` makes the suite hermetic: it sets deterministic fake credentials and `DB_PATH=:memory:`. Environment variables take precedence over the repo's `.env`, so tests never need local credentials.

Database tests use better-sqlite3 directly. Pipeline, render, and tokenize tests exercise the pure sync helpers with a fake provider.

## Module seams

- `src/discord/filters.ts` — ignore and synced-change predicates.
- `src/discord/channels.ts` — cache-first guild channel lookup shared by commands and replies.
- `src/discord/replies.ts` — reply quotes from the original source message, per-target link resolution with a bounded copy lookup cache, plus non-text labels.
- `src/discord/message-queue.ts` — per-message-id serialization.
- `src/discord/chunk-plan.ts` — pure edit/delete/send chunk reconciliation.
- `src/discord/list-embed.ts` — `/sync list` embed budget and truncation.
- `src/discord/webhook-errors.ts` — Discord 10015/10008/10003 taxonomy and gone detection.
- `src/translate/http.ts` — shared per-attempt timeout, retry budget, and labelled errors.
- `src/translate/response.ts` — shared provider response shape, missing-translation, and blank-translation validation.

## Conventions

- TypeScript is strict and ESM (`module`/`moduleResolution`: `nodenext`). Source imports use the `@/` alias mapped to `src/`, with explicit `.js` specifiers even in `.ts` files. Vitest maps the alias via `resolve.alias`; `npm run build` rewrites it in `dist/` with `tsc-alias`.
- All SQL and prepared statements live in `src/db/index.ts`; other modules use the exported query helpers.
- Translation backends implement `TranslationProvider` and are selected only in `createTranslationProvider`. Sync code receives the provider as an argument rather than importing a concrete backend.
- Message rendering and tokenization in `src/sync/` are pure and provider-agnostic; Discord API calls live in `src/discord/`.
- Keep behavior documentation in `docs/` in sync with user-visible changes.

## Build

`npm run build` runs `clean` as a `prebuild` step, removing `dist/` before `tsc` compiles.

There is currently no linter, formatter, or CI configuration in the repository; `npm run typecheck` and `npm test` are the automated checks.

## History

The [implementation plan](history/implementation-plan.md) is historical: it records the original design and is superseded by the current docs where they differ.
