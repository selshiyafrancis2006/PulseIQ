# Dependencies

## Checking

Run `npm ci` and then `npm audit` in `backend`, `frontend`, `agent` and
`apm-test-app`. Dependabot (`.github/dependabot.yml`) opens weekly updates.

## Overrides in the backend

Jest, a development dependency, pulled in versions of `glob` and `minimatch`
with moderate advisories. Production installs were not affected. `npm audit
fix --force` would have downgraded Jest, so `backend/package.json` overrides
`test-exclude`, `glob` and `minimatch` instead.

Remove the overrides once Jest depends on fixed versions itself: delete the
three entries, run `npm install`, then `npm audit` and `npm test`.

## Major upgrades not taken yet

These had no audit warning when checked on 30 December 2026. Upgrade one at a
time and run the tests after each.

| Package | Where |
|---|---|
| dotenv 17 to 18 | backend, agent |
| helmet 8 to 9 | backend |
| ipaddr.js 1 to 2 (used by the SSRF guard) | backend |
| nodemailer 10 to 11 | backend |
| systeminformation 5 to 6 | agent |
| eslint 9 to 10, jsdom 29 to 31, jest-dom 7 to 8 | frontend |
| react-chartjs-2 5 to 6, react-grid-layout 2 to 3 | frontend |

## Sample APM app

`apm-test-app` loads the middleware straight from `agent/`, so run `npm ci` in
both folders before starting it.
