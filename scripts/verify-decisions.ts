import { NodeServices } from "@effect/platform-node"
import { ConfigProvider, Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ActiveTracker } from "../server/ActiveTracker.ts"
import { Claude, decisionLog, type GrillOutput, issueContext } from "../server/Claude.ts"
import { makeWithSnippets } from "../server/CodeSnippet.ts"
import { Preferences } from "../server/Preferences.ts"
import { Refinements } from "../server/Refinements.ts"
import { SessionStore } from "../server/SessionStore.ts"
import { Transcriber } from "../server/Transcriber.ts"
import { transcriptNote } from "../server/TranscriptNote.ts"
import {
  type Decision,
  decisionsOf,
  draftDecisionChanges,
  liveDecisions,
  type Session,
  shortDate
} from "../src/domain/Session.ts"

type Found = GrillOutput["decisions"][number]

const rounds: Array<ReadonlyArray<Found>> = []
const found = (decision: string, extra: Partial<Found> = {}): Found => ({
  decision,
  question: null,
  comment: null,
  differsFromComment: null,
  differsNote: null,
  replaces: null,
  ...extra
})

const ALL_OPEN = {
  goal: { clear: false, note: "" },
  scope: { clear: false, note: "" },
  outOfScope: { clear: false, note: "" },
  acceptance: { clear: false, note: "" },
  technical: { clear: false, note: "" }
}

const ScriptedClaude = Layer.succeed(
  Claude,
  Claude.of({
    status: Effect.succeed({ ready: true, detail: "Scripted." }),
    lastKnownReady: Effect.succeed(true),
    grill: () =>
      Effect.succeed({
        output: { questions: [], decisions: rounds.shift() ?? [], checklist: ALL_OPEN },
        agentSessionId: undefined
      }),
    draft: (session) =>
      Effect.succeed({
        output: {
          title: session.issue.title,
          description: liveDecisions(session).map((d) => `- ${d.text}`).join("\n")
        },
        agentSessionId: undefined
      }),
    revise: (session) => Effect.succeed({ output: session.draft!, agentSessionId: undefined }),
    triage: () => Effect.succeed({ suggestion: "", issues: [] })
  })
)

const dataDir = await mkdtemp(join(tmpdir(), "refinements-decisions-"))

const layer = Refinements.layerNoDeps.pipe(
  Layer.provide([SessionStore.layer, ActiveTracker.layer, Preferences.layer, Transcriber.layer, ScriptedClaude]),
  Layer.provide([NodeServices.layer, FetchHttpClient.layer]),
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ DEMO: "1", DATA_DIR: dataDir, REPO_PATH: dataDir })))
)

const checks: Array<string> = []

const program = Effect.gen(function*() {
  const refinements = yield* Refinements

  const settled = (id: string) =>
    Effect.gen(function*() {
      for (let i = 0; i < 100; i++) {
        const session = yield* refinements.session(id)
        if (session.agent.status === "idle" || session.agent.status === "failed") return session
        yield* Effect.sleep("20 millis")
      }
      return yield* Effect.die("the agent never finished")
    })
  const round = (id: string, decisions: ReadonlyArray<Found>) =>
    Effect.gen(function*() {
      rounds.push(decisions)
      yield* refinements.startAgent(id, "grilling")
      return yield* settled(id)
    })
  const byText = (session: Session, text: string): Decision => {
    const decision = decisionsOf(session).find((d) => d.text === text)
    assert.ok(decision, `no decision "${text}"`)
    return decision
  }
  const set = (id: string, decision: Decision, status: Decision["status"], text = decision.text) =>
    refinements.updateDecision(id, decision.id, { text, status })

  const first = yield* refinements.create({ issue: "avisi/tools/refinements#12", repoPath: "", language: "en" })
  const id = first.id

  let session = yield* round(id, [
    found("Only the speaker edits an answer.", { comment: 1 }),
    found("Keep the original transcript.", { comment: 2 }),
    found("Support gets an email for every edit.")
  ])
  assert.deepEqual(decisionsOf(session).map((d) => d.status), ["proposed", "proposed", "accepted"])
  checks.push("comments become proposals, the team's own decisions are accepted")

  session = yield* set(id, byText(session, "Only the speaker edits an answer."), "rejected")
  assert.match(decisionLog(session), /- \(from c1\) Only the speaker edits an answer\./)
  assert.match(
    decisionLog(session),
    /d:\w+ \(from c2\) \(proposed, not confirmed yet\): Keep the original transcript\./
  )
  checks.push("the decision log tells Claude which comment each decision came from")

  const a = byText(session, "Support gets an email for every edit.")
  session = yield* round(id, [
    found("Only the person who spoke may change their answer.", { comment: 1 }),
    found("Keep the original transcript, word for word.", { comment: 2 }),
    found("Support sees edits in the admin list.", { replaces: `d:${a.id}` })
  ])
  assert.equal(decisionsOf(session).length, 4)
  checks.push("a comment that is already in the log, accepted or rejected, doesn't come back")

  const b = byText(session, "Support sees edits in the admin list.")
  assert.equal(byText(session, a.text).replacedBy, b.id)
  session = yield* round(id, [
    found("Support sees edits in the admin list and gets a daily summary.", { replaces: `d:${a.id}` })
  ])
  const c = byText(session, "Support sees edits in the admin list and gets a daily summary.")
  assert.equal(byText(session, a.text).replacedBy, b.id)
  assert.equal(byText(session, b.text).replacedBy, c.id)
  checks.push("replacing an already replaced decision extends the chain instead of breaking it")

  const refused = yield* Effect.flip(set(id, byText(session, a.text), "accepted"))
  assert.equal(refused._tag, "BadRequest")
  checks.push("a replaced decision can't be changed")

  session = yield* set(id, c, "rejected")
  assert.deepEqual(liveDecisions(session).map((d) => d.text), ["Support sees edits in the admin list."])
  checks.push("removing the newest decision brings back the one it replaced, not the oldest")

  yield* refinements.note(id, "We talked it through.", null)
  yield* refinements.startAgent(id, "drafting")
  session = yield* settled(id)
  assert.equal(draftDecisionChanges(session), 0)
  session = yield* set(id, byText(session, "Keep the original transcript."), "accepted")
  assert.equal(draftDecisionChanges(session), 1)
  session = yield* set(id, b, "accepted", "Support sees edits in the admin list, not by email.")
  assert.equal(draftDecisionChanges(session), 2)
  checks.push("the draft knows when decisions changed after it was written")

  yield* refinements.publish(id)
  const again = yield* refinements.create({ issue: "avisi/tools/refinements#12", repoPath: "", language: "en" })
  assert.notEqual(again.id, id)
  assert.equal(again.issue.comments.length, 3)
  const context = issueContext(again)
  assert.match(context, /## Comments\n### c1 · Jeroen/)
  assert.doesNotMatch(context, /### c3/)
  assert.match(context, /## Earlier refinements of this issue\n### Refinements/)
  session = yield* round(again.id, [
    found("Keep the original transcript.", { comment: 3 }),
    found("Only the speaker edits an answer.", { comment: 1 })
  ])
  assert.deepEqual(decisionsOf(session).map((d) => d.text), ["Only the speaker edits an answer."])
  checks.push("an earlier refinement is context for Claude, never a source of new proposals")

  const late = { ...session, language: "nl" as const }
  assert.equal(shortDate("2026-11-18T23:30:00Z", "nl"), "18 nov")
  assert.equal(shortDate("2026-11-18T23:30:00Z", "en"), "18 Nov")
  assert.match(transcriptNote(late), /<!-- refinements:decisions -->/)
  checks.push("dates are the same day in the app and in the published comment")

  const repo = join(dataDir, "repo")
  yield* Effect.promise(async () => {
    await mkdir(join(repo, "src"), { recursive: true })
    await writeFile(join(repo, "src/a.ts"), Array.from({ length: 7 }, (_, i) => `line ${i + 1}`).join("\n") + "\n")
    await writeFile(join(dataDir, "secret.txt"), "secret\n")
    await symlink(join(dataDir, "secret.txt"), join(repo, "src/link.txt"))
  })
  const withSnippets = yield* makeWithSnippets.pipe(Effect.provide(NodeServices.layer))
  const ref = (path: string, line: number | null) => ({ path, line, note: path })
  const refs = yield* withSnippets(repo, [
    ref("src/a.ts", 2),
    ref("src/a.ts", 6),
    ref("src/a.ts", 9),
    ref("src/a.ts", null),
    ref("../secret.txt", 1),
    ref(join(dataDir, "secret.txt"), 1),
    ref("src/link.txt", 1),
    ref("src/missing.ts", 1)
  ])
  assert.deepEqual(refs[0]!.snippet, { start: 2, lines: ["line 2", "line 3", "line 4", "line 5", "line 6"] })
  assert.deepEqual(refs[1]!.snippet, { start: 6, lines: ["line 6", "line 7"] })
  assert.deepEqual(refs.slice(2).map((r) => r.snippet), [
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined
  ])
  checks.push("code snippets come from inside the checkout only, a few lines from the referenced one")
})

try {
  await Effect.runPromise(Effect.provide(program, layer))
  console.log(`Decisions: ${checks.length} checks passed`)
  for (const name of checks) console.log(`  ✓ ${name}`)
} finally {
  await rm(dataDir, { recursive: true, force: true })
}
