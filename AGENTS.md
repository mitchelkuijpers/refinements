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
