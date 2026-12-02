# Conventions

- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope?): summary`, e.g. `feat: …`, `fix: …`, `refactor: …`, `build: …`, `docs: …`, `chore: …`.
- Work happens on a branch named after the commit type (`feat/…`, `fix/…`) and lands on `main` through a pull request.

# Vendored repositories

`repos/` holds external repositories as squashed git subtrees, as reference material:

- `repos/effect`: [Effect-TS/effect](https://github.com/Effect-TS/effect), `main`.

Rules:

- Before writing Effect code, read `repos/effect/LLMS.md` and the guides it links. Look in `repos/effect` for idiomatic usage, tests, module structure and API design, and prefer its patterns over guesses or web search results.
- Treat `repos/` as read-only: don't edit it unless asked, and never import from it. Application code imports from the installed packages. `repos/effect` follows `main`, which can be ahead of our installed `effect`; when they disagree, the installed version wins (`node_modules/effect`).
- Update a subtree with `git subtree pull --prefix=repos/effect https://github.com/Effect-TS/effect.git main --squash`.
