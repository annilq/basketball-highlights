# AGENTS.md

Basketball shot detection and highlights monorepo. See `README.md` for the business inventory, data flow, and implementation status.

## Commands

```bash
bun install
bun dev              # app, api, and shot-detector together
bun api:dev          # Hono + tRPC API
bun app:dev          # React SPA
bun lint
bun typecheck
bun test
bun run build        # api and app; plain `bun build` hits Bun's own bundler
bun html:build       # single-file offline client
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

- `apps/app/`: Vite + React 19 SPA with TanStack Router and TanStack Query, plus the frontend Worker (`worker.ts`) that proxies `/api/*` to `apps/api`.
- `apps/api/`: Hono and tRPC routers that forward detection and export requests to the Python service. No database, no auth, no email.
- `apps/shot-detector/`: FastAPI service with YOLOv8 hoop localization and OpenCV feature classification.
- `apps/html-client/`: single-file offline client that runs detection and export entirely in the browser.
- `packages/ui/`: shared shadcn/ui components. `packages/typescript-config/`: shared TS configs.
- `infra/`: Terraform for Cloudflare and optional GCP resources.

## Conventions

- Named imports, `.js` extensions for ESM, double quotes, semicolons, 80 char width, 2 spaces, trailing commas.
- Use `type` for definitions and `interface` for object shapes.
- Backend errors use `HTTPException` in Hono and `TRPCError` in tRPC. Every procedure uses `publicProcedure` from `apps/api/lib/trpc.ts`; there is no auth, so no `protectedProcedure`.
- React uses functional components with hooks. TanStack Query owns server state. UI strings live in `apps/app/lib/i18n/translations/` for both `en` and `zh`.
- Detection results are never persisted. The API returns the detector response and nothing else, so do not reintroduce a database to hold history.
- Terraform stack decisions live in `docs/specs/infra-terraform.md`.
- Before commit run `bun lint`, `bun typecheck`, `bun test`, and `bun run build`. Never commit secrets.

## Agent skills

### Issue tracker

Issues and specs live in the repo's GitHub Issues. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles map 1:1 to the default label names. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context. See `docs/agents/domain.md`.
