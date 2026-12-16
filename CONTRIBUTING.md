# Contributing

Developing `medusa-plugin-automations` locally.


```bash
npm test            # unit tests
npm run test:integration # needs Postgres and Redis, see below
npm run typecheck
npm run build
npm run dev         # rebuild on change and push to apps that ran plugin:add
npm run db:generate # needs DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD, DB_NAME
```

## Running the plugin locally

You develop the plugin in this directory and run it inside a Medusa app. Medusa's
yalc workflow links the two, so a rebuild here shows up in the app without
publishing to npm.

**What you need:** Node 22 or newer, Postgres, and Redis (event triggers and durable
runs use the Redis modules). The app should use the same `@medusajs/*` version this
plugin is built against (the devDependencies, `2.22.6` at the time of writing); a mismatch can give
duplicate copies of the framework and odd failures.

**1. Set up the plugin** (once, in this directory)

```bash
npm install
npm install --save-dev yalc   # only if the next step says it cannot find yalc
npx medusa plugin:publish     # builds the plugin and puts it in the local yalc store
```

**2. Add it to a Medusa app** (once, in the app's directory)

```bash
npx medusa plugin:add @kowalski21/medusa-plugin-automations
```

Then register it in the app's `medusa-config.ts`, as in the Install section of the README: the
plugin entry plus the Redis event bus and workflow engine modules. A minimal `.env`
for the app:

```bash
DATABASE_URL=postgres://user:password@localhost:5432/my-app
REDIS_URL=redis://localhost:6379
STORE_CORS=http://localhost:8000
ADMIN_CORS=http://localhost:5173,http://localhost:9000
AUTH_CORS=http://localhost:5173,http://localhost:9000
JWT_SECRET=supersecret
COOKIE_SECRET=supersecret
```

Create the plugin's tables and an admin user, once:

```bash
npx medusa db:migrate
npx medusa user -e admin@example.com -p supersecret
```

**3. Run both** (two terminals)

```bash
# in this directory: rebuilds on every change and pushes it to the app
npm run dev

# in the app
npx medusa develop
```

Open the admin at <http://localhost:9000/app> and look for **Automations** in the
sidebar.

**While you work**

- Changes to the admin (`src/admin`) are picked up by the app's dev server. If a
  republished build looks stale, exclude the plugin's admin entry from Vite's
  dependency prebundle in the app's `medusa-config.ts`:

  ```ts
  admin: {
    vite: () => ({ optimizeDeps: { exclude: ["@kowalski21/medusa-plugin-automations/admin"] } }),
  },
  ```

- Changes to server code (nodes, routes, the runner) need the app to load the new
  build. If a change does not appear, restart `medusa develop`.
- After changing a data model in `src/modules/automation/models`, generate a
  migration here and apply it in the app:

  ```bash
  DB_HOST=localhost DB_PORT=5432 DB_USERNAME=user DB_PASSWORD=password DB_NAME=my-app npm run db:generate
  # then, in the app
  npx medusa db:migrate
  ```

- Run `npm test` (unit tests) and `npm run typecheck` before committing. The
  integration tests need their own Postgres and Redis; see below.

**Trying a node of your own.** Register it from the app, for example at the top of
`medusa-config.ts` or in a loader, with `registerNode` from
`@kowalski21/medusa-plugin-automations/nodes`; see Custom nodes in the README.

If the plugin gains a dependency after the app added it (for example
`@xyflow/react` for the admin), npm may keep the old lockfile entry and not
install it, and the whole admin then fails to compile with `Failed to resolve
import`. Install the package in the app (`npm install <package>`); a normal
registry install of the plugin brings it in by itself.

## Integration tests

`npm run test:integration` boots this directory as a Medusa app using
`medusa-config.ts`. It needs a Postgres server and a Redis server. Defaults are
set in `integration-tests/setup.js` and can be overridden with environment
variables: `DB_HOST` (must be `localhost`, because the Medusa test runner only
disables SSL for that host name), `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD` and
`REDIS_URL`. The runner creates and drops its own databases.


## Releasing

1. Make sure the working tree is committed and `npm test` and `npm run typecheck` pass.
2. Bump the version: `npm version patch` (or `minor` / `major`).
3. Check what ships: `npm pack --dry-run`. The tarball holds `.medusa/server`, `bin`, the README and the LICENSE; spec files are excluded.
4. `npm publish`. `prepublishOnly` runs `npm run build` first, and `publishConfig` makes the package public.
5. Push the commit and the tag (`git push --follow-tags`) so the README links to `CONTRIBUTING.md`, `clusters.md` and `commerce-automations.md` resolve.

The `@medusajs/*` peer dependencies are ranges (`^2.22.6`). When you raise the Medusa version you develop against, update the devDependencies and the `medusaVersions` entry in `package.json` together.
