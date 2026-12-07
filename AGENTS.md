# Repository Guidelines

## Project Structure

- `frontend/src/` contains the React and TypeScript client. Keep sign-in, conversations, and calls in `auth/`, `chat/`, and `calls/`. Shared UI lives in `components/` and API clients in `api/`.
- `backend/src/` contains the Express API, gRPC server, SSE events, and access to PostgreSQL and Redis. SQL migrations live in `backend/migrations/`, the chat protocol in `backend/proto/chat.proto`, and integration tests in `backend/tests/`.
- `envoy/` contains proxy configuration. See `README.md` for local setup and deployment details.

## Build, Test, and Development

- Run `npm install` in both `backend/` and `frontend/`. Configure local PostgreSQL and Redis and set the environment variables documented in `README.md`.
- From `backend/`, run `npm run db:migrate` to apply the schema. Run `npm run db:seed` when you need local seed data and `npm run proto:gen` after editing the chat protocol.
- Run `npm run dev` in separate terminals for the backend and the Vite frontend. Run `npm run typecheck` and `npm run build` from each package to check types and verify the production build.

## Coding Style

Use TypeScript and two-space indentation. Follow nearby formatting and reuse existing components, services, and API clients. Use PascalCase for React components and their filenames, and camelCase for functions and variables. Keep local credentials in untracked environment files.

## Testing

Run `npm test` from `backend/`. Vitest integration tests use PGlite for PostgreSQL behavior. Follow the existing `*.integration.test.ts` naming pattern. Cover regressions at the affected entry point. For UI changes, check the affected flow in the browser at desktop and mobile widths.

## Commits and Pull Requests

Use short, imperative commit subjects. In the pull request, describe the behavior change and verification steps, link the issue when available, and attach screenshots for visible UI changes. Call out any database migration or environment changes reviewers need to apply.
