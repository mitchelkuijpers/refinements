# Refinements

Refine a GitLab issue by talking about it. The team sits around one laptop, talks the ticket through, and Claude grills you with the actual source code in hand. Your answers become the refined ticket, and the full transcript goes along with it.

```
GitLab issue ──▶ talk (Hex or Biscotti, local) ──▶ Claude reads the code, asks 1–3 questions
                        ▲                                         │
                        └──────────── answer out loud ◀───────────┘
                                         │
                              refined ticket ──▶ GitLab (description + transcript comment)
```

## How a session goes

1. **Pick a repository**: your GitLab projects, most recently active first, with how many issues carry the `ready-for-refinement` label. The app stays on it until you click Change. Pasting an issue link still works as a shortcut.
2. **Pick a ticket**: the labelled issues, with their open "is blocked by" links (GitLab Premium). "Help me pick" has Claude read the issues (not the code) and suggest an order, marking ones that are unclear or too big. The project is cloned into `.repos/` (or `REPO_PATH` is used), and the ticket language is Nederlands or English.
3. **Talk**: press the big red button (or the space bar) and discuss the ticket. Hex transcribes each recording locally; with [Biscotti](#hex-or-biscotti) the recording happens there and comes back with speaker names.
4. **Grill**: Claude (Agent SDK, read-only `Read`/`Grep`/`Glob` in the checkout) reads the issue, the comments and what you said, explores the code, and asks concrete questions with file references. Answer each one out loud, type it, or skip it. When a round is done, the next one starts by itself; the readiness ring shows how close the ticket is to ready.
5. **Draft**: "Write the ticket" turns everything into a GitLab Markdown description with goal, scope, out of scope, acceptance criteria, technical notes and open questions. Edit it if you want.
6. **Publish**: replaces the issue's title and description, adds the questions, answers and discussion as a collapsible comment, and swaps `ready-for-refinement` for `ready-for-development`. Then on to the next ticket.

To try it without tokens, run `DEMO=1 pnpm dev`: a small fake GitLab with example projects and issues, and a scripted Claude, so no tokens are spent.

Every round resumes the same agent session, so what Claude learned about the code in round one is still there in round five.

## Hex or Biscotti

`TRANSCRIBER` in the settings file picks what turns speech into text:

|            | `hex` (default)                   | `biscotti`                                                                          |
| ---------- | --------------------------------- | ----------------------------------------------------------------------------------- |
| Records    | the browser's microphone          | [Biscotti](https://github.com/scosman/Biscotti) itself: microphone and system audio |
| Stop       | in the app (button or space bar)  | in Biscotti                                                                         |
| Transcript | plain text                        | one paragraph per turn, with who said it (`Sanne: …`, `Speaker 2: …`)               |
| Needs      | Hex in Applications, or `HEX_BIN` | Biscotti with its MCP server on: Settings → General → MCP                           |

With Biscotti the record button opens `biscotti://record?title=Refinement group/project#12 · discussion`, which starts a recording there right away. The session shows "Recording in Biscotti"; stop the recording in Biscotti when you're done. The app then looks the meeting up through Biscotti's local MCP server (`http://127.0.0.1:8516/mcp`), waits for the transcript and adds it to the session by itself, as a discussion fragment or as the answer to the question you recorded it for. "Don't import" stops waiting; the recording stays in Biscotti. Speaker names are what Biscotti knows the moment its transcript is ready: a voice it hasn't put a name to arrives as `Speaker 2`, and names you give it afterwards stay in Biscotti.

`BISCOTTI_MCP_URL` and `BISCOTTI_OPEN` (the command that opens a `biscotti://` link, `open` by default) are there for testing. `node scripts/fake-biscotti.ts` is a stand-in for Biscotti's MCP server that prints the two settings to use with it, and `pnpm verify:transcription` runs both engines against stand-ins: a stub `hex` CLI and that fake, through the API and in a browser.

## Install it (on the Mac with Hex or Biscotti)

```sh
npm install -g https://github.com/mitchelkuijpers/refinements/releases/download/v0.1.0/refinements-0.1.0.tgz
refinements                                 # http://localhost:5180, opens the browser
```

Needs Node 22.12+, [Hex](https://github.com/anomalyco/hex) in Applications (or its `hex` CLI on `PATH`, or `HEX_BIN`) or Biscotti (`TRANSCRIBER=biscotti`), and Claude credentials (`ANTHROPIC_API_KEY` or a Claude Code login). The home page shows whether the transcriber and GitLab are reachable. Each [release](https://github.com/mitchelkuijpers/refinements/releases) has its own install line; the same command updates.

The first run creates `~/.config/refinements/.env` from `.env.example`: set `GITLAB_TOKEN` there and start it again. Sessions and project checkouts go to `~/.local/share/refinements`. `refinements --demo` runs it without GitLab or Claude (its sessions are kept apart; with `TRANSCRIBER=biscotti` it also plays a scripted Biscotti, unless `BISCOTTI_MCP_URL` is set), and `refinements --help` lists the options.

## Develop it

```sh
mise install           # Node 26, pnpm and hk, from mise.toml
mise run setup         # packages, Playwright's Chromium, .env from the example, git hooks
                       # then set GITLAB_TOKEN (scope: api) in .env
mise run dev           # http://localhost:5180
```

`mise run demo` starts it without GitLab or Claude.

The git hooks (hk, see `hk.pkl`) format staged files with dprint on commit, and run the typecheck, lint and format check on push. `mise run fix` formats everything.

Without mise: Node 26 and pnpm, then `pnpm install`, `cp .env.example .env` and `pnpm dev`.
