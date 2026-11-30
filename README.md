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

1. **Start**: paste a GitLab issue URL, optionally a local checkout (otherwise the issue's project is cloned into `.repos/`), and pick the ticket language (Nederlands / English).
2. **Talk**: press the big red button (or the space bar) and discuss the ticket. Hex transcribes each recording locally.
3. **Grill**: Claude (Agent SDK, read-only `Read`/`Grep`/`Glob` in the checkout) reads the issue, the comments and what you said, explores the code, and asks concrete questions with file references. Answer each one out loud, type it, or skip it. When a round is done, the next one starts by itself; the readiness ring shows how close the ticket is to ready.
4. **Draft**: "Write the ticket" turns everything into a GitLab Markdown description with goal, scope, out of scope, acceptance criteria, technical notes and open questions. Edit it if you want.
5. **Publish**: replaces the issue's title and description and adds the questions, answers and discussion as a collapsible comment.

Every round resumes the same agent session, so what Claude learned about the code in round one is still there in round five.

## Run it (on the Mac with Hex)

```sh
pnpm install
cp .env.example .env   # set GITLAB_TOKEN (scope: api)
pnpm dev               # http://localhost:5180
```

Needs Node 22+, [Hex](https://github.com/anomalyco/hex) with its `hex` CLI on `PATH` (or `HEX_BIN`), and Claude credentials (`ANTHROPIC_API_KEY` or a Claude Code login). The home page shows whether Hex and GitLab are reachable.

## Layout

- `server/`: the JSON API, mounted on Vite's dev server (one process, one port)
  - `api.ts`: routes; agent runs are asynchronous and the UI polls while they run
  - `agent.ts`: the grilling and drafting prompts, plus the transcript comment
  - `hex.ts`: `hex transcribe <file>` (WebM/Opus straight from the browser)
  - `gitlab.ts`: issue fetch/update, comments, project checkout
  - `store.ts`: sessions as JSON files in `data/sessions/`
- `src/`: the UI, built with [Effect UI](https://ui.effect.website)
  - `domain/Session.ts`: the Schemas shared by server and UI
  - `pages/HomePage.ts`, `pages/sessions/SessionPage.ts`
  - `services/Recorder.ts`: the microphone (MediaRecorder + level meter)
