# Refinements

Refine a GitLab or GitHub issue by talking about it. The team sits around one laptop, talks the ticket through, and Claude grills you with the actual source code in hand. Your answers become the refined ticket, and the full transcript goes along with it.

```
issue ─────────▶ talk (Hex or Biscotti, local) ──▶ Claude reads the code, asks 1–3 questions
                        ▲                                         │
                        └──────────── answer out loud ◀───────────┘
                                         │
                              refined ticket ──▶ GitLab or GitHub (description + transcript comment)
```

## How a session goes

1. **Pick a repository**: your GitLab projects or GitHub repositories, most recently active first, with how many issues carry the `ready-for-refinement` label. The app stays on it until you click Change. Pasting an issue link still works as a shortcut.
2. **Pick a ticket**: the labelled issues, with their open "is blocked by" links (GitLab Premium, or GitHub issue dependencies). "Help me pick" has Claude read the issues (not the code) and suggest an order, marking ones that are unclear or too big. The project is cloned into `.repos/` (or `REPO_PATH` is used), and the ticket language is Nederlands or English. It starts from the language chosen at setup, and a project remembers the language of its last session.
3. **Talk**: press the big red button (or the space bar) and discuss the ticket. Hex transcribes each recording locally; with [Biscotti](#hex-or-biscotti) the recording happens there and comes back with speaker names.
4. **Grill**: Claude (Agent SDK, read-only `Read`/`Grep`/`Glob` in the checkout) reads the issue, the comments and what you said, explores the code, and asks concrete questions with file references. Answer each one out loud, type it, or skip it. When a round is done, the next one starts by itself; the readiness ring shows how close the ticket is to ready.
5. **Draft**: "Write the ticket" turns everything into a Markdown description with goal, scope, out of scope, acceptance criteria, technical notes and open questions. Edit it if you want.
6. **Publish**: replaces the issue's title and description, adds the questions, answers and discussion as a collapsible comment, and swaps `ready-for-refinement` for `ready-for-development`. Then on to the next ticket.

To try it without tokens, run `DEMO=1 pnpm dev`: a small fake GitLab with example projects and issues, and a scripted Claude, so no tokens are spent. `ISSUE_TRACKER=github DEMO=1 pnpm dev` does the same with a fake GitHub.

Every round resumes the same agent session, so what Claude learned about the code in round one is still there in round five.

## GitLab or GitHub

One running instance works with one issue tracker. `ISSUE_TRACKER=gitlab` or `ISSUE_TRACKER=github` picks it. Without that setting it is GitHub when only `GITHUB_TOKEN` is set, GitLab when `GITLAB_TOKEN` is set, and otherwise whichever CLI is logged in (`glab` first, then `gh`).

The easiest way to sign in is the tracker's own CLI: `glab auth login` or `gh auth login`. Refinements asks the CLI for the token (it may live in the keychain, and OAuth tokens are refreshed when GitLab or GitHub refuses one), and for the host: `glab`'s default `host` with its `api_protocol` and `subfolder`, or `gh`'s logged-in host, github.com first. A token in `.env` wins over the CLI, but only for its own host: `GITLAB_URL`/`GITHUB_URL`, or gitlab.com/github.com when those aren't set. The CLI's host always goes with the CLI's token. Requests use `glab`'s per-host `proxy`, `ca_cert` and `skip_tls_verify`; otherwise they follow `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`, which is all `gh` uses. Cloning uses the same settings.

|                 | GitLab                                                    | GitHub                                                                                                                                        |
| --------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign in         | `glab auth login`, or `GITLAB_TOKEN` with the `api` scope | `gh auth login`, or `GITHUB_TOKEN`: classic with the `repo` scope, or fine-grained with Issues (read and write), Contents and Metadata (read) |
| Self-hosted     | `glab`'s host, or `GITLAB_URL`                            | `gh`'s host, `GH_HOST`, or `GITHUB_URL` for GitHub Enterprise; `GITHUB_API_URL` only when the API isn't at `<url>/api/v3`                     |
| Issue reference | the URL, or `group/project#123`                           | the URL, or `owner/repo#123`                                                                                                                  |
| Blockers        | "is blocked by" links (Premium)                           | issue dependencies; where GitHub doesn't have them, no blockers are shown                                                                     |

On GitHub, pull requests are never listed or opened, archived repositories and ones without issues are left out, repositories are sorted by their last push, and the search looks through your 1,000 most recently pushed repositories.

A session remembers which tracker its issue lives in; sessions from before GitHub support are GitLab ones. After switching an instance to the other tracker the earlier sessions still open and can be read, but publishing them is refused until `ISSUE_TRACKER` points back at their tracker.

## Hex or Biscotti

`TRANSCRIBER` in the settings file picks what turns speech into text:

|            | `hex` (default)                   | `biscotti`                                                                          |
| ---------- | --------------------------------- | ----------------------------------------------------------------------------------- |
| Records    | the browser's microphone          | [Biscotti](https://github.com/scosman/Biscotti) itself: microphone and system audio |
| Stop       | in the app (button or space bar)  | in Biscotti                                                                         |
| Transcript | plain text                        | one paragraph per turn, with who said it (`Sanne: …`, `Speaker 2: …`)               |
| Needs      | Hex in Applications, or `HEX_BIN` | Biscotti with its MCP server on: Settings → General → MCP                           |

With Biscotti the record button opens `biscotti://record?title=Refinement group/project#12 · discussion`, which starts a recording there right away. The session shows "Recording in Biscotti"; stop the recording in Biscotti when you're done. The app then looks the meeting up through Biscotti's local MCP server (`http://127.0.0.1:8516/mcp`), waits for the transcript and adds it to the session by itself, as a discussion fragment or as the answer to the question you recorded it for. "Don't import" stops waiting; the recording stays in Biscotti. Speaker names are what Biscotti knows the moment its transcript is ready: a voice it hasn't put a name to arrives as `Speaker 2`, and names you give it afterwards stay in Biscotti.

`BISCOTTI_MCP_URL` and `BISCOTTI_OPEN` (the command that opens a `biscotti://` link, `open` by default) are there for testing. `node scripts/fake-biscotti.ts` is a stand-in for Biscotti's MCP server that prints the two settings to use with it, and `pnpm verify:transcription` runs both engines against stand-ins: a stub `hex` CLI and that fake, through the API and in a browser. `pnpm verify:setup` does the same for the setup screen: stub `gh`, `glab` and `hex` CLIs, a stub GitHub API and a fake microphone, through the API and in a browser, with screenshots in `test-results/setup/`.

## Install it (on the Mac with Hex or Biscotti)

```sh
npm install -g https://github.com/mitchelkuijpers/refinements/releases/download/v0.1.0/refinements-0.1.0.tgz
refinements                                 # http://localhost:5180, opens the browser
```

Needs Node 22.12+, [Hex](https://github.com/anomalyco/hex) in Applications (or its `hex` CLI on `PATH`, or `HEX_BIN`) or Biscotti (`TRANSCRIBER=biscotti`), and Claude credentials (a Claude Code login, or `ANTHROPIC_API_KEY` when there is no login). Each [release](https://github.com/mitchelkuijpers/refinements/releases) has its own install line; the same command updates.

The first run opens a setup screen. It checks the issue tracker, Claude, the transcriber and the microphone, and says how to fix what is missing. Sign in with `gh`, `glab` or `claude` in another terminal, or start Hex or Biscotti, press **Check again**, and carry on: no restart. A change to the settings file (a token, `ANTHROPIC_API_KEY`, `ISSUE_TRACKER`) needs a restart, because Refinements reads it once at startup. It asks for the ticket language once, and the top bar keeps showing the status; click it to come back. Without Hex or Claude you can still start and type notes.

Sign in with `glab auth login` or `gh auth login`. A Claude Code login is used when there is one; `ANTHROPIC_API_KEY` only when there is none. The first run creates `~/.config/refinements/.env` from `.env.example` for everything else; a `GITLAB_TOKEN` or `GITHUB_TOKEN` set there wins over the CLI. Sessions and project checkouts go to `~/.local/share/refinements`. `refinements --demo` runs it without an issue tracker or Claude (its sessions are kept apart; with `TRANSCRIBER=biscotti` it also plays a scripted Biscotti, unless `BISCOTTI_MCP_URL` is set), and `refinements --help` lists the options.

## Start it in a project

Run `refinements` inside a git checkout and it opens on that project's tickets. It reads the `origin` remote (or the first remote) and works out the tracker:

1. github.com and `*.ghe.com` are GitHub, gitlab.com is GitLab;
2. otherwise a `.gitlab-ci.yml` or `.github/workflows` in the checkout;
3. otherwise `gitlab` or `github` in the host name;
4. otherwise the CLI that is logged in to that host (`gh` or `glab`).

The tracker then talks to that host, and the browser opens on the project instead of the list; **Change** still shows them all. Claude reads a fresh clone, not your working copy. An `ISSUE_TRACKER`, `GITLAB_URL` or `GITHUB_URL` that points elsewhere wins: the startup output says so and you get the full list. `refinements --no-project` ignores the checkout.

## Develop it

```sh
mise install           # Node 26, pnpm and hk, from mise.toml
mise run setup         # packages, Playwright's Chromium, .env from the example, git hooks
                       # then glab auth login or gh auth login (or a token in .env)
mise run dev           # http://localhost:5180
```

`mise run demo` starts it without an issue tracker or Claude.

The git hooks (hk, see `hk.pkl`) format staged files with dprint on commit, and run the typecheck, lint and format check on push. The hook scripts live in `.githooks/`, so a branch from before they were added simply has no hooks. `mise run fix` formats everything.

Without mise: Node 26 and pnpm, then `pnpm install`, `cp .env.example .env` and `pnpm dev`.
