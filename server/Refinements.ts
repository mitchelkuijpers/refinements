import { Config, Context, Effect, FiberMap, Layer, Path } from "effect"
import { BadRequest, ClaudeError, GitLabError, HexError, NoSpeech, SessionNotFound } from "../src/domain/Api.ts"
import type { Backlog, Project, Triage } from "../src/domain/Project.ts"
import { type Config as AppConfig, type Draft, type Language, type Question, reference, type Segment } from "../src/domain/Session.ts"
import { Claude } from "./Claude.ts"
import { GitLab } from "./GitLab.ts"
import { Hex } from "./Hex.ts"
import { SessionStore, type StoredSession } from "./SessionStore.ts"
import { transcriptNote } from "./TranscriptNote.ts"

// What the team does in a refinement: pick a project and a ticket, talk,
// answer Claude's questions, and publish the refined ticket. Agent runs take
// a while, so they run in the background: the call answers at once with the
// session "grilling" or "drafting", and the UI polls until it settles.

export class Refinements extends Context.Service<Refinements, {
  readonly config: Effect.Effect<AppConfig>
  readonly projects: (search: string) => Effect.Effect<ReadonlyArray<Project>, GitLabError>
  readonly backlog: (project: string) => Effect.Effect<Backlog, BadRequest | GitLabError>
  readonly triage: (project: string, language: Language) => Effect.Effect<Triage, GitLabError | ClaudeError>
  readonly sessions: SessionStore["Service"]["list"]
  readonly session: (id: string) => Effect.Effect<StoredSession, SessionNotFound>
  readonly create: (input: { issue: string; repoPath: string; language: Language }) => Effect.Effect<StoredSession, GitLabError>
  readonly record: (
    id: string,
    input: { audio: Uint8Array; mime: string; durationMs: number; questionId: string | null }
  ) => Effect.Effect<StoredSession, SessionNotFound | NoSpeech | HexError>
  readonly note: (id: string, text: string, questionId: string | null) => Effect.Effect<StoredSession, SessionNotFound | BadRequest>
  readonly startAgent: (id: string, kind: "grilling" | "drafting") => Effect.Effect<StoredSession, SessionNotFound>
  readonly saveDraft: (id: string, draft: Draft) => Effect.Effect<StoredSession, SessionNotFound>
  readonly skip: (id: string, questionId: string) => Effect.Effect<StoredSession, SessionNotFound>
  readonly setLanguage: (id: string, language: Language) => Effect.Effect<StoredSession, SessionNotFound>
  readonly publish: (id: string) => Effect.Effect<StoredSession, SessionNotFound | BadRequest | GitLabError>
}>()("refinements/Refinements") {
  static readonly layerNoDeps = Layer.effect(
    Refinements,
    Effect.gen(function*() {
      const store = yield* SessionStore
      const gitlab = yield* GitLab
      const hex = yield* Hex
      const claude = yield* Claude
      const path = yield* Path.Path
      const defaultRepoPath = yield* Config.String("REPO_PATH").pipe(Config.withDefault(""))
      const home = yield* Config.String("HOME").pipe(Config.withDefault("~"))
      // One agent run per session at a time; they stop with the server.
      const runs = yield* FiberMap.make<string>()

      const now = Effect.map(Effect.clockWith((clock) => clock.currentTimeMillis), (ms) => new Date(ms).toISOString())

      // In the team's own time zone, not UTC.
      const isToday = (iso: string | null, today: string) =>
        iso !== null && new Date(iso).toDateString() === new Date(today).toDateString()

      const addSegment = (id: string, text: string, durationMs: number, questionId: string | null) =>
        store.update(id, (session) =>
          Effect.gen(function*() {
            const segment: Segment = {
              id: yield* store.newId,
              at: yield* now,
              kind: questionId ? "answer" : "discussion",
              questionId,
              text,
              durationMs
            }
            return {
              ...session,
              transcript: [...session.transcript, segment],
              questions: session.questions.map((q) => (q.id === questionId ? { ...q, status: "answered" as const } : q))
            }
          }))

      const appendActivity = (id: string) => (line: string) =>
        store.update(id, (session) => ({
          ...session,
          agent: { ...session.agent, activity: [...session.agent.activity, line].slice(-8) }
        })).pipe(Effect.ignore)

      const grill = (id: string) =>
        Effect.gen(function*() {
          const current = yield* store.load(id)
          const cursor = current.transcript.length
          const { agentSessionId, output } = yield* claude.grill(current, appendActivity(id))
          return yield* store.update(id, (s) =>
            Effect.gen(function*() {
              const round = Math.max(0, ...s.questions.map((q) => q.round)) + 1
              const questions = yield* Effect.forEach(output.questions, (q) =>
                Effect.map(store.newId, (qid): Question => ({
                  id: qid,
                  round,
                  text: q.question,
                  why: q.why,
                  codeRefs: q.codeRefs,
                  explanation: q.explanation,
                  status: "open"
                })))
              return {
                ...s,
                questions: [...s.questions, ...questions],
                agentSessionId,
                agentCursor: cursor,
                agent: {
                  status: "idle" as const,
                  activity: [],
                  error: null,
                  readiness: output.readiness,
                  readinessNote: output.readinessNote
                }
              }
            }))
        })

      const draft = (id: string) =>
        Effect.gen(function*() {
          const current = yield* store.load(id)
          const { agentSessionId, output } = yield* claude.draft(current, appendActivity(id))
          return yield* store.update(id, (s) => ({
            ...s,
            draft: output,
            agentSessionId,
            agent: { ...s.agent, status: "idle" as const, activity: [], error: null }
          }))
        })

      const startAgent = Effect.fn("Refinements.startAgent")(function*(id: string, kind: "grilling" | "drafting") {
        const session = yield* store.load(id)
        if (session.agent.status === "grilling" || session.agent.status === "drafting") return session
        const started = yield* store.update(id, (s) => ({
          ...s,
          agent: { ...s.agent, status: kind, activity: [], error: null }
        }))
        const work = kind === "grilling" ? grill(id) : draft(id)
        yield* FiberMap.run(
          runs,
          id,
          work.pipe(
            Effect.tapCause((cause) => Effect.logError(`The agent failed ${kind}`, cause)),
            Effect.catchCause((cause) => {
              const failure = cause.reasons.find((r) => r._tag === "Fail")
              const message = failure && failure._tag === "Fail" ? failure.error.message : "The agent stopped unexpectedly."
              return store.update(id, (s) => ({
                ...s,
                agent: { ...s.agent, status: "failed" as const, activity: [], error: message }
              })).pipe(Effect.ignore)
            })
          ),
          { onlyIfMissing: true }
        )
        return started
      })

      // The grill is a conversation: once the team has answered or skipped
      // every question of the round, the next round starts without anyone
      // clicking.
      const continueGrilling = (session: StoredSession, questionId: string | null) => {
        const roundDone = questionId !== null && session.questions.length > 0 &&
          session.questions.every((q) => q.status !== "open")
        return roundDone && session.agent.status === "idle" && session.draft === null
          ? startAgent(session.id, "grilling")
          : Effect.succeed(session)
      }

      return Refinements.of({
        config: Effect.map(hex.status, (status) => ({
          gitlabConfigured: gitlab.configured,
          hexAvailable: status.available,
          hexDetail: status.detail,
          defaultRepoPath
        })),

        // The project of the most recent session is the one the team was on.
        projects: (search) =>
          Effect.all([gitlab.listProjects(search), store.all], { concurrency: 2 }).pipe(
            Effect.map(([found, sessions]) => {
              const last = sessions[0]?.issue.projectPath
              return found.map((project) => ({ ...project, lastUsed: project.path === last }))
            })
          ),

        backlog: Effect.fn("Refinements.backlog")(function*(project) {
          if (project === "") return yield* new BadRequest({ message: "Which project?" })
          const [candidates, sessions, today] = yield* Effect.all([gitlab.listCandidates(project), store.all, now], {
            concurrency: 2
          })
          const here = sessions.filter((s) => s.issue.projectPath === project)
          return {
            project,
            label: gitlab.labels.toRefine,
            candidates: candidates.map((c) => ({
              ...c,
              sessionId: here.find((s) => s.issue.iid === c.iid && s.publishedAt === null)?.id ?? null
            })),
            refinedToday: here
              .filter((s) => isToday(s.publishedAt, today))
              .map((s) => ({ iid: s.issue.iid, title: s.issue.title, sessionId: s.id }))
          }
        }),

        triage: Effect.fn("Refinements.triage")(function*(project, language) {
          const candidates = yield* gitlab.listCandidates(project)
          if (candidates.length === 0) return { suggestion: "", issues: [] }
          const inputs = yield* Effect.forEach(candidates, (c) =>
            Effect.map(gitlab.fetchIssue(`${project}#${c.iid}`), (issue) => ({
              issue,
              blockedBy: c.blockedBy.map((b) => b.reference)
            })), { concurrency: 8 })
          const result = yield* claude.triage(inputs, language)
          // Keep only issues that exist, each once.
          const known = new Set(candidates.map((c) => c.iid))
          const seen = new Set<number>()
          return {
            suggestion: result.suggestion,
            issues: result.issues.filter((i) => known.has(i.iid) && !seen.has(i.iid) && seen.add(i.iid))
          }
        }),

        sessions: store.list,
        session: store.load,

        create: Effect.fn("Refinements.create")(function*(input) {
          const issue = yield* gitlab.fetchIssue(input.issue)
          // Picking an issue that already has an open session continues it.
          const open = (yield* store.all).find((s) => reference(s.issue) === reference(issue) && s.publishedAt === null)
          if (open) return open
          const requested = input.repoPath.trim()
          const repoPath = requested !== ""
            ? path.resolve(requested.replace(/^~(?=$|\/)/, home))
            : yield* gitlab.checkoutProject(issue.projectPath)
          const at = yield* now
          return yield* store.save({
            id: yield* store.newId,
            createdAt: at,
            updatedAt: at,
            issue,
            repoPath,
            language: input.language,
            transcript: [],
            questions: [],
            agent: { status: "idle", activity: [], error: null, readiness: 0, readinessNote: "" },
            draft: null,
            publishedAt: null
          })
        }),

        record: Effect.fn("Refinements.record")(function*(id, { audio, durationMs, mime, questionId }) {
          yield* store.load(id)
          const text = yield* hex.transcribe(audio, mime)
          if (text === "") return yield* new NoSpeech()
          const session = yield* addSegment(id, text, durationMs, questionId)
          return yield* continueGrilling(session, questionId)
        }),

        note: Effect.fn("Refinements.note")(function*(id, text, questionId) {
          if (text.trim() === "") return yield* new BadRequest({ message: "Write something first." })
          const session = yield* addSegment(id, text.trim(), 0, questionId)
          return yield* continueGrilling(session, questionId)
        }),

        startAgent,

        saveDraft: (id, draft) => store.update(id, (s) => ({ ...s, draft })),

        skip: (id, questionId) =>
          store.update(id, (s) => ({
            ...s,
            questions: s.questions.map((q) =>
              q.id === questionId && q.status === "open" ? { ...q, status: "skipped" as const } : q
            )
          })).pipe(Effect.flatMap((session) => continueGrilling(session, questionId))),

        setLanguage: (id, language) => store.update(id, (s) => ({ ...s, language })),

        // Replaces the issue's title and description, adds the transcript as
        // a comment, and moves the issue to the refined label.
        publish: Effect.fn("Refinements.publish")(function*(id) {
          const session = yield* store.load(id)
          if (!session.draft) return yield* new BadRequest({ message: "Draft the refined ticket first." })
          const { iid, projectPath } = session.issue
          yield* gitlab.updateIssue(projectPath, iid, session.draft)
          yield* gitlab.addNote(projectPath, iid, transcriptNote(session))
          const at = yield* now
          return yield* store.update(id, (s) => ({ ...s, publishedAt: at }))
        })
      })
    })
  )

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide([SessionStore.layer, GitLab.layer, Hex.layer, Claude.layer])
  )
}
