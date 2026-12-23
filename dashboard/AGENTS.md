<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Conventions for this directory

- **English only**: all UI text (labels, titles, placeholders, toasts, error messages, `aria-label`, metadata), API error messages, code comments and config comments in `dashboard/` must be in English. Never use Chinese or any other language. Use `lang="en"` and English locales (`en-US`) for date/number formatting.
- Use **Bun** for packages and scripts (`bun install`, `bun dev`, `bun run build`, `bun test`, `bunx shadcn@latest add <name>`). Commit only `bun.lock`; never generate `package-lock.json`.
- Unit tests live next to the module they test (`*.test.ts`, `bun:test`) and never reach external services; `bun run build` runs them, so a failing test blocks the image build. Add or update tests when changing SQL building, auth, request validation or abuse scoring.
- The image is built from `Dockerfile`, which `terraform/dashboard` runs via `az acr build`. Runtime config comes only from environment variables (see `.env.example`); no `.env` goes into the image.
- The browser only calls `/api/*`, always through `src/lib/client/api.ts` (which adds `Authorization: Bearer <token>`). E2B / Azure credentials may only be used in `src/lib/server/`.
- See `docs/dashboard.md` at the repo root for details.
