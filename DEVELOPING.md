## Installation

### Prerequisites

| Tool | Version |
|---|---|
| [Node](https://nodejs.org/en/download/) | 22.x (run `nvm use` in the repo root; [nvm](https://github.com/nvm-sh/nvm) reads `.nvmrc`) |
| [Yarn](https://classic.yarnpkg.com/en/docs/install) | 1.x. Yarn 2+ does not work with this repo |
| [Docker](https://docs.docker.com/get-docker/) | Runs Postgres 11.5 and Redis for development |

### Setup

1. Run `yarn install --frozen-lockfile` in this directory.
2. Create `packages/server/.env.development`:

   ```ini
   DB_URL=postgres://postgres@localhost:5432/dev
   DOMAIN=http://localhost:3000
   UPLOAD_LOCATION=uploads
   # Generate with: npx web-push generate-vapid-keys
   PUBLICKEY=<vapid public key>
   PRIVATEKEY=<vapid private key>
   EMAIL=mailto:you@example.com
   ADMIN_SESSION_SECRET=dev-only-not-a-secret
   OIDC_ISSUER_URL=http://localhost:8180/realms/staging
   OIDC_CLIENT_ID=dev-officehours
   KHOURY_ADMIN_URL=http://localhost:4100
   KHOURY_ADMIN_TOKEN=dev-khoury-admin-token
   KHOURY_SEMESTER=202710
   ```

   This file is not committed. Use your own VAPID keypair here, not the test keypair in `.env.test` (see [Testing](#testing)).

   > **Note:** TypeORM 0.3 takes the migration path instead of `-n`: `yarn migration:generate migration/Name`.
   > Run migrations with `yarn migration:run` (the bare `yarn typeorm ...` CLI needs `-d data-source.ts` for every command except `migration:create`).

3. Create the uploads folder: `mkdir packages/server/uploads`.
4. Run `yarn dev:db:up` to start Postgres and Redis in Docker. `yarn dev:db:down` stops them. The Postgres container creates the `dev` and `test` databases on first start.
5. Start oauth2-proxy and the fake Keycloak: follow `oauth2-proxy-demo/README.md` (`./init-secrets.sh`, copy `.env.example` to `.env`, then `docker compose up -d`). The app is only reachable through the proxy, because every API request needs the ID token it forwards.
6. Run `yarn dev`, then open https://localhost:4443 and pick a test user on the fake Keycloak page.
7. Open https://localhost:4443/dev. **Seed Data** deletes all data in the dev database and loads test data (course CS 2500 with queues and questions). The seed users are linked to these fake Keycloak users:

   | Fake Keycloak user | Role |
   |---|---|
   | `liu.sta@northeastern.edu`, `takayama.a@northeastern.edu` | Student |
   | `stenzel.w@northeastern.edu`, `chu.daj@northeastern.edu` | TA |
   | `li.edwa@northeastern.edu` | Professor |
   | any other user in `oauth2-proxy-demo/fake-keycloak/users.json` | User with no courses (created on first login) |

   To switch users, log out from the profile menu and pick another user.

8. For the admin panel, run `yarn cli create:admin <username>` and log in at http://localhost:3000/admin.

Users log in through oauth2-proxy and Keycloak. oauth2-proxy forwards each request with the user's ID token in `Authorization: Bearer …`, and the API verifies it and finds the user by their Keycloak `sub` (`packages/server/src/login/jwt.strategy.ts` and `packages/server/src/oidc`). Signing out goes to `/oauth2/sign_out?rd=/signed-out`. The `/dev` page and the `/api/v1/seeds/*` endpoints only work when `DOMAIN` is not the production URL.

Keycloak users get their courses from Khoury Admin: when a Keycloak request resolves a user, the API starts a background sync for them (section groups by email, memberships by email and NUID), at most once every 24 hours per user (`UserModel.lastKhourySyncAt`). The request never waits on it, and a failed sync is logged and retried 24 hours later. Users without a NUID get section groups only.

### Ports

These are hardcoded.

| Port | Service |
|---|---|
| 3000 | Dev proxy (`infrastructure/dev/devProxy.js`), which serves the app and the API on one origin |
| 3001 | Next.js |
| 3002 | NestJS API |
| 4100 | Fake Khoury Admin stub (`packages/server/khoury-admin-stub/server.js`), started by `yarn dev` as the `stub` process. Dev only. Override with `KHOURY_STUB_PORT`. People and groups: `packages/server/khoury-admin-stub/README.md` |
| 5432 | Postgres |
| 6379 | Redis |

### Server environment variables

The server loads `packages/server/.env`, then `packages/server/.env.development` when `NODE_ENV` isn't `production`. If both set a variable, the value in `.env` wins. `yarn dev:stub` reads both files too, so `NODE_ENV=production` set there stops the stub. Tests do not read either file; they use `packages/server/.env.test` (see [Testing](#testing)).

| Variable | Used for |
|---|---|
| `NODE_ENV` | `production` turns off TypeORM `synchronize` and skips `.env.development` |
| `DOMAIN` | Base URL of the app. The app treats itself as production only when this is `https://officehours.khoury.northeastern.edu` |
| `DB_URL` | Postgres connection string |
| `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID` | The Keycloak realm and client whose ID tokens the API accepts from oauth2-proxy. For the fake Keycloak in `oauth2-proxy-demo`: `http://localhost:8180/realms/staging` and `dev-officehours` |
| `PUBLICKEY`, `PRIVATEKEY`, `EMAIL` | VAPID keypair and contact (`mailto:` or `https:` URL) for web push. The server does not start without them |
| `UPLOAD_LOCATION` | Folder for profile photos and course calendar files, relative to `packages/server` |
| `ADMIN_SESSION_SECRET` | Signs admin panel sessions |
| `KHOURY_ADMIN_URL` | Base URL of the Khoury Admin API that OH calls for course data. In dev this is the stub. `.env.development` is local and untracked, so add `KHOURY_ADMIN_URL=http://localhost:4100` yourself |
| `KHOURY_ADMIN_TOKEN` | Application token sent as `Authorization: Token <key>` on every Khoury Admin call. There is no default: if it is empty, calls fail before any request is sent. Add `KHOURY_ADMIN_TOKEN=dev-khoury-admin-token` to your `.env.development`. `yarn dev:stub` reads `packages/server/.env` and `.env.development` when they exist, with `.env` winning like it does for the server, so the stub and the server share this value. The stub expects it unless its own `KHOURY_ADMIN_TOKEN` env var says otherwise, and answers 401 to anything else |
| `KHOURY_SEMESTER` | Semester code the server asks Khoury Admin about, such as `202710` (Fall 2026). Add `KHOURY_SEMESTER=202710` to your `.env.development`. This is the single term used by sign-in sync, so bump it each term |
| `KHOURY_STUB_PORT` | Port for the fake Khoury Admin stub (default 4100). Read by the stub, not the server |
| `KHOURY_STUB_FAIL` | Makes the stub fail every request: `500`, `slow` or `badshape`. Read by the stub, not the server |
| `SENTRY_APM_DSN`, `SERVICE_VERSION` | Optional Sentry setup |

User emails are unique only among legacy rows (`keycloakSub IS NULL`, index `IDX_user_model_email_legacy`), so a Keycloak user can share an email with a legacy row. A local dev database that already holds duplicate legacy emails will fail `synchronize` at boot. Remove the duplicates or run `yarn dev:db:reset`, which wipes all local data.

Semesters are unique per `(season, year)` (index `IDX_semester_model_season_year`). If your local database already has duplicate semesters, `synchronize` fails at boot. To find them, run `SELECT season, year, array_agg(id ORDER BY id) FROM semester_model GROUP BY season, year HAVING count(*) > 1;`. To merge them, move the courses to one id (`UPDATE course_model SET "semesterId" = <kept id> WHERE "semesterId" IN (<other ids>);`) and delete the other semester rows. Before deleting, check that the merge does not leave two courses with the same CRN or section group name in one semester. You can also run `yarn dev:db:reset`, which wipes all local data.

**When you add a required variable**, add it to your `.env.development`, to this table, and to `packages/server/.env.test` with a test-only value. Otherwise tests will pass on machines that have the variable and fail in CI.

## Technologies

- [Next.js](https://nextjs.org/docs/getting-started) lets us do server-side and client-side React rendering, as well as write backend API endpoints (we don't use this for KOH).
  It also gives us developer ergonomics like hot reload in dev.

- [nestjs](https://nestjs.com/) runs our backend http api. It gives us controllers and services and helps neaten the code

- [Typescript](https://www.typescriptlang.org/docs/home.html) lets us write maintainable, scalable Javascript

- [Postgresql](https://www.postgresql.org/docs/11/index.html) is a very reliable and popular SQL database that is great for 99% of applications

- [TypeORM](https://typeorm.io/) lets us query Postgres easily and with Typescript validating our schema.

- [Docker](https://www.docker.com/products/docker-desktop) sets up a consistent Postgres + Redis environment on all developer's machines

- [Redis](https://redis.io/) passes live-update (Server-Sent Events) messages between API instances, holds locks for the scheduled jobs, and stores admin panel sessions

- [Cypress](https://www.cypress.io/) is used for frontend E2E tests

## File Structure

Source code is in the `packages` folder.

`app` is the next.js app (frontend). Routing is done using the file system. For example, the page `/app/pages/xyz.tsx` would be served at `domain.com/xyz`. Pages are rendered server-side and hydrated client side. Data fetching can happen on the server or client. [Learn more](https://nextjs.org/docs/basic-features/data-fetching)

`server` is the server (backend) that runs the REST API and the Server-Sent Events stream for live queue updates. Each API route is controlled by a module, with a controller and its modules. [Learn more](https://nestjs.com/)

`api-client` is a library to wrap network calls to the api in a neater, **type-safe** interface. Every backend route should be accessible through `api-client`

`common` is where common code, globals, and types go. It is imported into the other three packages.

The `infrastructure` folder is for docker and other deployment files. You can mostly ignore it.

## Developing

Run `yarn dev` at root level to get everything running and hot-reloading. `yarn test` at root level runs the server's unit and integration tests; you can also run `yarn test` inside `packages/server`. Be sure to have the db running with `yarn dev:db:up` before running dev or tests.

Your IDE should do type-checking for you. You can run type-checks manually with `yarn tsc`. The server build (`nest build --webpack`) transpiles without type-checking, so type errors do not fail `yarn build`. `yarn lint` runs eslint.

`yarn cli <command>` runs the server's CLI commands (`create:admin`, `heatmap:generate`, `semester_insights:generate`, `semester:toggleActiveSemester`, and one-off `backfill:*` commands). It starts the full server module, so TypeORM `synchronize` is on unless `NODE_ENV=production` is set.

## Migrations

In development TypeORM `synchronize` is on, so entity changes are applied to the dev database when the server starts. In production it is off, and schema changes are applied with `yarn migration:run`.

After changing an entity, run `yarn migration:generate migration/[migration-name]` and commit the file it writes to `packages/server/migration/`. `dev:db:reset` (and so `migration:generate`) refuses to drop any database other than `dev` or `test`. The script runs `dev:db:reset` and `migration:run` against the `DB_URL` database before generating. The TypeORM CLI reads `DB_URL` from `packages/server/.env` only, and defaults to `postgres://postgres@localhost:5432/dev`.

### Adding an API Route

1. Add its request body and response types in `common`
2. Add routes to the NestJS server in `server` (using the `common` types) (to do this, read the NestJS docs, or refer to the wiki written in the future :P )
3. Add client functions in `api-client` calling the endpoint (using the `common` types)

### Adding to the frontend app

Every component in `pages` is served publicly. See https://nextjs.org/docs/routing/introduction. Break pages down into components and add to `components` folder.
Each page should have the `Navbar` up top -- refer to other pages for each page. Consistency, consistency, consistency.

### Testing

Server unit tests (`*.spec.ts`) are colocated with the file they test. Server integration tests are in `packages/server/test/` (`*.integration.ts`). Both use the `test` database on `localhost:5432` and reset its schema on each run. The frontend has no unit tests.

#### Test configuration

Tests read their environment from **`packages/server/.env.test`**, which is committed to the repo. It holds test-only values (including a throwaway VAPID keypair) so tests run the same way on every machine and in CI, without needing `.env.development` or repository secrets.

- Never put real or production secrets in `.env.test`, and never reuse its keys or secrets in `.env.development` or production. The one exception is the placeholder `KHOURY_ADMIN_TOKEN=dev-khoury-admin-token`: it is a fake-server value, not a secret.
- Keep the file named `.env.test`. The server only loads `.env` and `.env.development`, so these values can never reach a running server.
- The test database connection is hard-coded in `TestTypeOrmModule` (`packages/server/test/util/`), so `DB_URL` is not needed in `.env.test`.

#### Writing server tests

- **Close what you open.** Every spec that creates a Nest testing module should close it in `afterAll` with `await module?.close()` (or `await app?.close()` for integration tests). This closes the database connections; a spec that skips it can leave Jest hanging with "Jest did not exit one second after the test run has completed."
- **Mock services you aren't testing.** `NotificationService` configures web push in its constructor. In specs that only depend on it (for example `question.service.spec.ts`), override it with `.overrideProvider(NotificationService).useValue({ notifyUser: jest.fn() })`. Integration tests can use `modifyMockNotifs` from `test/util/testUtils.ts`.
- **Don't import app-level files into tests.** Importing `src/bootstrap.ts` or `AppModule` pulls in the real TypeORM config and registers a second data source. Shared app setup that tests need, like `addGlobalsToApp`, lives in `src/app-globals.ts`.
- **New entities** must be registered in `TestTypeOrmModule`'s `entities` list, or tests that touch them fail with a "No metadata" error.
- **Avoid parallel queries on one connection.** Inside a transaction, run queries one after another instead of with `Promise.all`. Saving many entities in a single `save([...])` call can also trigger a `pg` deprecation warning ("Calling client.query() when the client is already executing a query"); in test helpers, saving them one at a time avoids it.

#### Debugging test failures

- If you see "You are trying to `import` a file after the Jest environment has been torn down", look further up the output for the first real error. It usually means test setup failed (missing config, database unreachable) while TypeORM was still initializing.
- `npx jest --runInBand` runs test files one at a time so warnings and errors appear under the file that caused them. Add `NODE_OPTIONS=--trace-deprecation` to get stack traces for deprecation warnings.
- `npx jest --detectOpenHandles` shows what is keeping Jest from exiting.

#### Continuous integration

`.github/workflows/test.yml` runs `yarn test` on every pull request with Node 20, using Postgres 11.5 and Redis as service containers. It needs no repository secrets, because test configuration comes from `.env.test`, so pull requests from forks work too. If tests start failing only in CI, check first for a variable that exists in your `.env.development` but is missing from `.env.test`.

#### End to end tests

End to end (E2E) tests are in the `cypress` folder and run through oauth2-proxy at https://localhost:4443, so `yarn dev` and the containers in `oauth2-proxy-demo` (`docker compose up -d`) both have to be running. They use the `/api/v1/seeds/*` endpoints to create test data.
Before each test, the `proxyLogin` command logs in to oauth2-proxy as the fake Keycloak user in the `OAUTH_PROXY_USER` setting in `cypress.json`, so the seed requests get through. Each user a test creates (`createAndLoginTA` and so on in `cypress/utils.js`) is linked to the next `cypress.*` user in `oauth2-proxy-demo/fake-keycloak/users.json`, so tests never change the roles of the dev seed users, and the test logs in as them through the fake Keycloak. A test that needs more users than that file has fails with a message saying to add some.
To run them headlessly, do `yarn cypress:run`. To watch them run interactively, use `yarn cypress:open`.
`.github/workflows/cypress.yml` runs them the same way as locally: it starts the containers in `oauth2-proxy-demo` (creating `.env` from `.env.example` and a self-signed certificate with `init-secrets.sh`), then runs `yarn ci:start` and the tests through https://localhost:4443. If they fail only in CI, the workflow prints the containers' logs at the end.

### Installing new packages

Install packages from `cd` into the project you want to install the package for, then run `yarn add <PACKAGE>`. For instance, if you want to install a frontend
package, `cd packages/app` and then `yarn add <FRONTEND PACKAGE>`

## Style

[Prettier](https://prettier.io/), a highly opinionated code formatter, and eslint (`--fix`) run on staged files right before you commit to git (husky + lint-staged). So don't worry about formatting your code! You can also get the Prettier extension in most IDEs, or run `yarn pretty-quick` if you want to.

# Production

Production runs on a Khoury VM: nginx in front of Next.js (port 3001) and the API (port 3002), each run as two pm2 instances from `infrastructure/prod/ecosystem.config.js`, with Postgres and Redis on the same machine. `infrastructure/prod/README.md` describes an older Ubuntu setup.

On the VM, admin accounts are created with `yarn cli create:admin <name>`.
