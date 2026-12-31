<!-- OPENSPEC:START -->

# OpenSpec Instructions

These instructions are for AI assistants working in this project.

Always open `@/openspec/AGENTS.md` when the request mentions planning/proposals or introduces breaking changes.

Use `@/openspec/AGENTS.md` to learn how to create and apply change proposals.

Keep this managed block so 'openspec update' can refresh instructions.

<!-- OPENSPEC:END -->

# AGENTS.md

Basketball shot detection and highlights monorepo. See `README.md` for the business inventory, data flow, and implementation status.

## Commands

```bash
bun install
bun dev              # web, api, app, and shot-detector together
bun web:dev          # Astro marketing site
bun api:dev          # Hono + tRPC API
bun app:dev          # React SPA
bun lint
bun typecheck
bun test
bun build            # email, web, api, app
bun --filter @repo/db generate
bun --filter @repo/db push
bun --filter @repo/db migrate
bun --filter @repo/db studio
bun --filter @repo/db seed
```

Python detection service.

```bash
cd apps/shot-detector
uv venv
source .venv/bin/activate
uv sync
uv run uvicorn app:app --port 8000
```

`apps/api/routers/shotDetection.ts` calls `http://localhost:8000` directly. Start the Python service when working on detection.

## Layout

- `apps/web/`: Astro 5 static marketing site and Hono edge router `worker.ts`.
- `apps/app/`: Vite + React 19 SPA with TanStack Router and TanStack Query.
- `apps/api/`: Hono, tRPC routers, Better Auth, and Resend email delivery.
- `apps/shot-detector/`: FastAPI service with YOLOv8 hoop localization and OpenCV feature classification.
- `db/`: Drizzle schemas, migrations, and seeds.
- `packages/ui/`: shared shadcn/ui components. `packages/email/`: React Email templates. `packages/typescript-config/`: shared TS configs.
- `infra/`: Terraform for Cloudflare and optional GCP resources.

## Conventions

- Named imports, `.js` extensions for ESM, double quotes, semicolons, 80 char width, 2 spaces, trailing commas.
- Use `type` for definitions and `interface` for object shapes. Export Drizzle types with `typeof table.$inferSelect`.
- Backend errors use `HTTPException` in Hono and `TRPCError` in tRPC. Use `protectedProcedure` from `apps/api/lib/trpc.ts` for authenticated procedures.
- React uses functional components with hooks. TanStack Query owns server state. UI strings live in `apps/app/lib/i18n/translations/` for both `en` and `zh`.
- Auth hint cookie design lives in `docs/adr/001-auth-hint-cookie.md`. Terraform stack decisions live in `docs/specs/infra-terraform.md`.
- Before commit run `bun lint`, `bun typecheck`, `bun test`, and `bun build`. Never commit secrets.

## Agent skills

### Issue tracker

Issues and specs live in the repo's GitHub Issues. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles map 1:1 to the default label names. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context. See `docs/agents/domain.md`.
