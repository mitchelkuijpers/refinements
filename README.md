# Refinements

Refine a GitLab issue by talking about it. The team sits around one laptop, talks the ticket through, and Claude grills you with the actual source code in hand. Your answers become the refined ticket, and the full transcript goes along with it.

```
GitLab issue ──▶ talk (Hex · Parakeet v3, local) ──▶ Claude reads the code, asks 1–3 questions
                        ▲                                         │
                        └──────────── answer out loud ◀───────────┘
                                         │
                              refined ticket ──▶ GitLab (description + transcript comment)
```

## How a session goes

1. **Pick a repository**: your GitLab projects, most recently active first, with how many issues carry the `ready-for-refinement` label. The app stays on it until you click Change. Pasting an issue link still works as a shortcut.
2. **Pick a ticket**: the labelled issues, with their open "is blocked by" links (GitLab Premium). "Help me pick" has Claude read the issues (not the code) and suggest an order, marking ones that are unclear or too big. The project is cloned into `.repos/` (or `REPO_PATH` is used), and the ticket language is Nederlands or English.
3. **Talk**: press the big red button (or the space bar) and discuss the ticket. Hex transcribes each recording locally.
4. **Grill**: Claude (Agent SDK, read-only `Read`/`Grep`/`Glob` in the checkout) reads the issue, the comments and what you said, explores the code, and asks concrete questions with file references. Answer each one out loud, type it, or skip it. When a round is done, the next one starts by itself; the readiness ring shows how close the ticket is to ready.
5. **Draft**: "Write the ticket" turns everything into a GitLab Markdown description with goal, scope, out of scope, acceptance criteria, technical notes and open questions. Edit it if you want.
6. **Publish**: replaces the issue's title and description, adds the questions, answers and discussion as a collapsible comment, and swaps `ready-for-refinement` for `ready-for-development`. Then on to the next ticket.

To try it without tokens, run `DEMO=1 pnpm dev`: a small fake GitLab with example projects and issues, and a scripted Claude, so no tokens are spent.

Every round resumes the same agent session, so what Claude learned about the code in round one is still there in round five.

## Install it (on the Mac with Hex)

```sh
npm install -g https://github.com/mitchelkuijpers/refinements/releases/download/v0.1.0/refinements-0.1.0.tgz
refinements                                 # http://localhost:5180, opens the browser
```

Needs Node 22.12+. Each [release](https://github.com/mitchelkuijpers/refinements/releases) has its own install line; the same command updates. To release: bump `version` in `package.json`, then push a matching tag (`git tag v0.2.0 && git push origin v0.2.0`). The Release workflow builds, checks that it installs and starts, and publishes it. For a local build, `pnpm pack` makes the same `.tgz`.

The first run creates `~/.config/refinements/.env` from `.env.example`: set `GITLAB_TOKEN` there and start it again. Sessions and project checkouts go to `~/.local/share/refinements`. `refinements --demo` runs it without GitLab or Claude (its sessions are kept apart), and `refinements --help` lists the options.

## Develop it

```sh
mise install           # Node 26 and pnpm, from mise.toml
mise run setup         # packages, Playwright's Chromium, .env from the example
                       # then set GITLAB_TOKEN (scope: api) in .env
mise run dev           # http://localhost:5180
```

`mise run demo` starts it without GitLab or Claude, and `mise run check` runs the typecheck, the linter and the explanation checks.

Without mise: Node 26 and pnpm, then `pnpm install`, `cp .env.example .env` and `pnpm dev`. Also needs [Hex](https://github.com/anomalyco/hex) in Applications (or its `hex` CLI on `PATH`, or `HEX_BIN`), and Claude credentials (`ANTHROPIC_API_KEY` or a Claude Code login). The home page shows whether Hex and GitLab are reachable.

## Layout

Server and UI are both [Effect v4](https://effect.website/docs/v4/getting-started/installation). The server is a set of services composed with layers, and the API is one `HttpApi` definition that the server implements and the UI derives its client from.

- `server/`: the JSON API, mounted on Vite's dev server (one process, one port)
  - `main.ts`: the installed `refinements` command (an `effect/cli` command): serves the build from `pnpm build` and the same API, without Vite
  - `Http.ts`: the API's handlers; `dev.ts` mounts them on Vite
  - `Refinements.ts`: what a session does. Agent runs are fibers in the background, one per session, and the UI polls while they run
  - `Claude.ts`: the grilling and drafting prompts and the Agent SDK run; `ClaudeFake.ts` is the scripted one for demo mode
  - `Hex.ts`: `hex transcribe <file>` (WebM/Opus straight from the browser)
  - `GitLab.ts`: issue fetch/update, comments, project checkout; `GitLabFake.ts` is the in-memory one for demo mode
  - `SessionStore.ts`: sessions as JSON files in `data/sessions/`
  - `TranscriptNote.ts`: the transcript comment posted when publishing
- `src/`: the UI, built with [Effect UI](https://ui.effect.website)
  - `domain/Api.ts`: the API (routes, payloads, errors) shared by server and UI
  - `domain/Session.ts`, `domain/Project.ts`: the Schemas shared by server and UI
  - `pages/HomePage.ts`, `pages/sessions/SessionPage.ts`
  - `services/Api.ts`: the UI's client for the API
  - `services/Recorder.ts`: the microphone (MediaRecorder + level meter)

Claude's explanations are freeform HTML, so they render in an iframe with `sandbox="allow-scripts"` and no `allow-same-origin`: their scripts run in an opaque origin and can't read the app, its cookies or its API. A CSP blocks every request except Mermaid, Chart.js and the fonts, and `postMessage` is the only channel out (`src/components/Explanation.ts`).

The code has no comments: names, types and small functions carry the intent, and `local/no-comments` (`lint/no-comments.js`) fails the lint on any comment except tool directives such as `oxlint-disable` or `@ts-expect-error`. `pnpm lint --fix` removes them.

`pnpm typecheck` runs TypeScript through [`@effect/tsgo`](https://github.com/Effect-TS/tsgo), which adds Effect's own diagnostics. `pnpm lint` runs [Oxlint](https://oxc.rs) with Effect's rules (the `recommended` preset from `@effect/tsgo`, see `.oxlintrc.json`), and any warning fails it. Its `outdated-api` rule flags Effect APIs that were removed or renamed in v4. For the same diagnostics in your editor, point it at `node_modules/.bin/effect-tsgo` as its TypeScript server (`effect-tsgo tsc --lsp --stdio`).
