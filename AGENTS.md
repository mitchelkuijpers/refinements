# Conventions

- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope?): summary`, e.g. `feat: …`, `fix: …`, `refactor: …`, `build: …`, `docs: …`, `chore: …`.
- Work happens on a branch named after the commit type (`feat/…`, `fix/…`) and lands on `main` through a pull request.
- Before writing Effect code, read `node_modules/effect/AGENTS.md` and the guides it links in `node_modules/effect/ai-docs/`: they match the installed Effect version.

# Verifying work

- End-to-end checks are how we test. Don't write unit tests, and never add tests after the code to cover it.
- A feature that isn't trivial gets an end-to-end check in `scripts/verify-<feature>.ts`, run as `pnpm verify:<feature>` and added to `pnpm verify`. It drives the real server and a real browser (Playwright) against stand-ins for what's outside the app: stub `gh`/`glab`/`hex` CLIs, a stub tracker API, the fake Biscotti, a fake microphone.
- Every check leaves an artifact that shows what it verified: screenshots (dark and light) and any text it produced, in `test-results/<feature>/`. Running it again gives the same artifact.
- Before pushing: `mise run check` (typecheck, lint, formatting and `pnpm verify`). CI runs the same and keeps `test-results/` as the run's artifact; put the relevant screenshots in the PR.
