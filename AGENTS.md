# Conventions

- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope?): summary`, e.g. `feat: …`, `fix: …`, `refactor: …`, `build: …`, `docs: …`, `chore: …`.
- Work happens on a branch named after the commit type (`feat/…`, `fix/…`) and lands on `main` through a pull request.

# Vendored repositories

`repos/` holds external repositories as squashed git subtrees, as reference material:

- `repos/effect`: [Effect-TS/effect](https://github.com/Effect-TS/effect) at the release tag of the `effect` version in `package.json` (now `effect@4.2.0`).

Rules:

- Before writing Effect code, read `repos/effect/LLMS.md` and the guides it links. Look in `repos/effect` for idiomatic usage, tests, module structure and API design, and prefer its patterns over guesses or web search results.
- Treat `repos/` as read-only: don't edit it unless asked, and never import from it. Application code imports from the installed packages.
- When you upgrade `effect`, update the subtree to the same release in the same pull request: `git subtree pull --prefix=repos/effect https://github.com/Effect-TS/effect.git effect@<version> --squash`. Merge pull requests that add or update a subtree with a merge commit, not a squash: `git subtree pull` finds the last import through the `git-subtree-split` line in its commit message.

# Verifying work

- End-to-end checks are how we test. Don't write unit tests, and never add tests after the code to cover it.
- A feature that isn't trivial gets an end-to-end check in `scripts/verify-<feature>.ts`, run as `pnpm verify:<feature>` and added to `pnpm verify`. It drives the real server and a real browser (Playwright) against stand-ins for what's outside the app: stub `gh`/`glab`/`hex` CLIs, a stub tracker API, the fake Biscotti, a fake microphone.
- Every check leaves an artifact that shows what it verified: screenshots (dark and light) and any text it produced, in `test-results/<feature>/`. Running it again gives the same artifact.
- Before pushing: `mise run check` (typecheck, lint, formatting and `pnpm verify`). CI runs the same and keeps `test-results/` as the run's artifact; put the relevant screenshots in the PR.
