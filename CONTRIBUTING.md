# Contributing to Atara ERP

## Branching Model (Trunk-Based Promotion: `main` + `dev`)

| Branch     | Purpose                                                  | Rules                                                                                                    |
| ---------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `main`     | Production-ready, released code. Default branch.         | Never commit directly. Only receive merges from `dev` via a release PR. Every commit must be deployable. |
| `dev`      | Integration branch for the next release.                 | Never commit directly. Feature/fix PRs target `dev`. Must stay green at all times.                       |
| `feat/*`   | New features, for example `feat/catalog-uom`.            | Branch from `dev`, open PR back into `dev`.                                                              |
| `fix/*`    | Non-urgent bug fixes, for example `fix/fefo-lock-order`. | Branch from `dev`, open PR back into `dev`.                                                              |
| `hotfix/*` | Urgent production fixes.                                 | Branch from `main`, PR into `main`, then cherry-pick/merge back into `dev`.                              |

```text
feat/* ──PR──▶ dev ──release PR──▶ main ──tag vX.Y.Z──▶ production
```

### Feature workflow

1. Update `dev` and create a branch:
   ```bash
   git switch dev
   git pull --ff-only origin dev
   git switch -c feat/<short-description>
   ```
2. Commit in small, focused commits using Conventional Commits (enforced by hooks locally).
3. Push and open a pull request **targeting `dev`**. PR title must also follow Conventional Commits.
4. CI must be green (`format:check`, `lint`, `typecheck`, unit tests, e2e tests, integration tests, build). Address review comments.
5. Squash-merge into `dev` (recommended) and delete the feature branch.

### Promoting `dev` to `main` (release workflow)

1. Ensure `dev` is green in CI and all release-scope PRs are merged.
2. Open a release PR from `dev` to `main` titled `chore(release): vX.Y.Z`.
3. Validate the PR checklist, CI, and if applicable the CD build + smoke test.
4. Merge the release PR (merge commit or fast-forward, never force-push `main`).
5. Tag the release on the merge commit and push the tag:
   ```bash
   git switch main
   git pull --ff-only origin main
   git tag -a vX.Y.Z -m "release: vX.Y.Z"
   git push origin vX.Y.Z
   ```
6. CD runs on pushes to `main` and builds/smoke-tests the production image.
7. Sync `dev` with `main` after release:
   ```bash
   git switch dev
   git merge --ff-only main
   git push origin dev
   ```

### Hotfix workflow

1. Branch from `main`: `git switch -c hotfix/<description> main`.
2. Open a PR into `main`; after merge and release, merge/cherry-pick the fix into `dev`.
3. Never bypass required CI checks or force-push shared branches.

### Recommended GitHub branch protection

- Protect `main` and `dev`: require PRs, at least one approval, require status check `Quality Gate`, require branches to be up to date, disallow force pushes and deletions.
- Restrict direct pushes to `main` and `dev` to repository administrators/release automation only.

## Conventional Commits

Commit messages and PR titles must use the format:

```text
<type>(optional scope): <short summary>
```

Allowed types: `feat`, `fix`, `chore`, `docs`, `refactor`, `test`, `ci`, `build`, `perf`, `revert`.

Examples:

```text
feat(inventory): add FEFO allocation service
fix(treasury): lock account row before balance update
chore(ci): cache pnpm store
docs: document dev to main release flow
```

Use the imperative mood, keep the summary under ~72 characters, and explain the "why" in the body when non-obvious. Reference issues with `Closes #123`.

## Local Development (Dev Container)

All tooling runs inside the Dev Container (`/workspace`); do not rely on host Node/PostgreSQL.

```bash
# From the host
docker compose -f .devcontainer/docker-compose.yml up -d --build
# Or in VS Code: Dev Containers: Reopen in Container
```

On first container creation, `pnpm install` runs automatically if `package.json` exists. When `package.json` or the lockfile changes, run `pnpm install --frozen-lockfile` (or `pnpm install` to update the lockfile).

### Local Database Bootstrap

The database container starts with the administrative role `atara_user`. The API runs as the least-privilege `atara_app` role and migrations run as the object-owning `atara_migrator` role. After the first database start, or whenever role configuration changes, run inside the Dev Container:

```bash
pnpm db:provision
pnpm db:migrate
```

`pnpm db:provision` must be run with the administrative credentials configured in your local `.env` (see `.env.example`). Never run the API as the administrative role, and never commit real credentials. See [README.md](./README.md#database-roles-and-migrations) for role responsibilities and deployment order.

### Quality gates and Git hooks

Husky hooks are installed by the `prepare` script when dependencies are installed:

- **pre-commit:** `lint-staged` runs ESLint `--fix` and Prettier on staged `*.ts` files.
- **pre-push:** runs `pnpm typecheck && pnpm test` so broken code never leaves the container.

Do not bypass hooks with `--no-verify`. Fix the underlying issue instead.

### Commands

| Command                       | Purpose                                    |
| ----------------------------- | ------------------------------------------ |
| `pnpm format`                    | Format TypeScript files with Prettier.             |
| `pnpm format:check`              | Fail if files are not formatted (CI gate).         |
| `pnpm lint` / `pnpm lint:fix`    | ESLint check / auto-fix.                           |
| `pnpm typecheck`                 | Strict TypeScript check without emit.              |
| `pnpm test`                      | Unit tests (Jest).                                 |
| `pnpm test:e2e`                  | E2E tests (Jest + Supertest).                      |
| `pnpm test:integration`          | Database integration tests (requires test DB).     |
| `pnpm db:provision`              | Provision/update database roles and privileges.    |
| `pnpm db:migrate`                | Apply migrations (`-- down`, `--steps=N`, etc.).   |
| `pnpm db:status`                 | Show migration status and checksum state.          |
| `pnpm build`                     | NestJS production build.                           |
| `pnpm start:dev`                 | Start API with watch mode on port `3000`.          |

## Pull Request Rules

- Every PR targets `dev` (except `hotfix/*` and release PRs targeting `main`).
- Keep PRs focused and reasonably small; one logical change per PR.
- PR description must use `.github/PULL_REQUEST_TEMPLATE.md` and complete the checklist.
- Add/update tests for behavior changes. New modules require at least unit tests for domain rules.
- Update `.env.example` and documentation when configuration or contracts change.
- Never commit secrets, credentials, or local `.env` files.
- CI (`Quality Gate`) must pass before merge; reviewers must verify the architectural guardrails in [`docs/architecture/ARCHITECTURE.md`](./docs/architecture/ARCHITECTURE.md).
- Database schema changes must include a migration and be reviewed for decimal/UoM/ledger compatibility. New migrations are forward-only by default; any down migration must be explicitly planned and tested. Keep runtime code on the least-privilege database role and never grant runtime DDL or ownership.

## Engineering Guardrails

Before contributing business logic, read [`docs/architecture/ARCHITECTURE.md`](./docs/architecture/ARCHITECTURE.md). The non-negotiables are:

1. No floating-point math for quantities or money (`DECIMAL`/`NUMERIC` + `decimal.js`).
2. All stock internally in `base_uom`.
3. ACID transactions and row-level locks for FEFO and balance updates.
4. Append-only ledgers; posted documents are reversed, never mutated/deleted.
5. Strict module boundaries; no cross-module repository tampering.
