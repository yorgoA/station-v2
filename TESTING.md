# Testing & CI

There is no staging environment. Work happens on a branch, goes into `main`
through a pull request, and Vercel deploys `main` to production.

```
branch  ->  pull request into main  ->  checks pass  ->  merge  ->  production
```

Only `main` is deployed (see `apps/web/vercel.json`), so branches and pull
requests get no preview site.

## Pull request checks

`.github/workflows/pr-checks.yml` runs on every pull request into `main`.
Neither job needs a database or any secret.

| Check | What it runs |
|---|---|
| `lint-format-typecheck` | `next lint`, `prettier --check`, `tsc` |
| `build` | `next build` with placeholder Supabase values |

Both are required status checks in `main`'s branch protection rule.

**These checks never run the app.** Sign-in, page rendering and role
permissions are not tested before a merge, so try changes to those by hand.

## Device check and employee view

The database rules of both, on a throwaway Postgres on your own computer (`brew install postgresql`):

```bash
bash db/tests/run-database-tests.sh
```

The check itself, in a real browser with a simulated device, is played by the portal's tests
(`npm run e2e` in the `station-portal` repository). They run this app from a clean copy, with a
throwaway database, and call every API route with a sign-in that has not passed the check. They
also call every one as the owner in employee view and as a real employee, and compare the answers.

## Playwright tests (manual only)

`e2e/` holds browser and API tests that don't write business data. They need a
running app and one login per role. CI does not run them.

```bash
cd e2e
cp .env.example .env   # set the URL and one login per role
npm install
npx playwright install --with-deps chromium
npm run test:smoke        # fast subset
npm run test:regression   # everything else
npm run test:all          # both
npm run report            # open the HTML report from the last run
```

**Covered:**
- Login works and rejects bad credentials cleanly (no crash)
- Each role lands on the right dashboard and it renders with no console errors
- Every nav item per role at least responds and mounts without a client-side
  crash (`e2e/tests/regression/pages.spec.ts`)
- Unauthenticated requests get 401, a role can't call another role's
  manager-only endpoints (403), the endpoints that _should_ work for a role
  still do, and a failing request never leaks a raw error message to the client
- AppShell's client-side role gate redirects cross-role visits instead of
  rendering the other role's page
- The Monitors page's KPI row and "Linked kWh (included)" column render
- `/api/today` is closed to signed-out visitors, employees and collectors and
  open to a manager; `/today` sends a signed-out visitor to the login page and
  an employee back to their dashboard
- `/api/manager/month` (the manager home) is closed to signed-out visitors and
  employees, and gives a manager the same month, billed amount and kWh as
  `/api/today`; the generator kWh is read from the server

**Not covered:** the owner role itself (there is no owner login in `e2e/.env`;
check by hand that an owner lands on `/today` and is turned away from every
other page), and write flows -- submitting a billing batch, approving and
posting it, recording a QR collection and validating it. There is only one
database, so don't add write tests that would run against real data.
