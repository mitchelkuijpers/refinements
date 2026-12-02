import { Config, Context, Effect, FiberMap, Layer, Path, Predicate } from "effect"
import {
  BadRequest,
  ClaudeError,
  IssueTrackerError,
  NoSpeech,
  SessionNotFound,
  TranscriberError
} from "../src/domain/Api.ts"
import { turnsToText } from "../src/domain/Capture.ts"
import type { Backlog, Project, Triage } from "../src/domain/Project.ts"
import { providerName } from "../src/domain/Provider.ts"
import {
  CHECKLIST,
  type CommentSource,
  type Config as AppConfig,
  type Decision,
  decisionSnapshot,
  decisionsOf,
  type DecisionStatus,
  type Draft,
  type GrillAsk,
  isBusy,
  isEarlierRefinement,
  type Language,
  type Question,
  reference,
  replacementOf,
  sameComment,
  type Segment
} from "../src/domain/Session.ts"
import type { MicrophoneTest, Setup } from "../src/domain/Setup.ts"
import { ActiveTracker } from "./ActiveTracker.ts"
import { Claude, type GrillOutput } from "./Claude.ts"
import { makeWithSnippets } from "./CodeSnippet.ts"
import { DemoMode } from "./Demo.ts"
import type { IssueTracker } from "./IssueTracker.ts"
import { Launch } from "./Launch.ts"
import { Preferences } from "./Preferences.ts"
import { SessionStore, type StoredSession } from "./SessionStore.ts"
import { Transcriber } from "./Transcriber.ts"
import { transcriptNote } from "./TranscriptNote.ts"

const LONGEST_MICROPHONE_TEST_BYTES = 5 * 1024 * 1024

export class Refinements extends Context.Service<Refinements, {
  readonly config: Effect.Effect<AppConfig>
  readonly setup: Effect.Effect<Setup>
  readonly chooseLanguage: (language: Language) => Effect.Effect<Setup>
  readonly testMicrophone: (
    input: { audio: Uint8Array; mime: string }
  ) => Effect.Effect<MicrophoneTest, BadRequest | NoSpeech | TranscriberError>
  readonly projects: (search: string) => Effect.Effect<ReadonlyArray<Project>, IssueTrackerError>
  readonly backlog: (project: string) => Effect.Effect<Backlog, BadRequest | IssueTrackerError>
  readonly triage: (project: string, language: Language) => Effect.Effect<Triage, IssueTrackerError | ClaudeError>
  readonly sessions: SessionStore["Service"]["list"]
  readonly session: (id: string) => Effect.Effect<StoredSession, SessionNotFound>
  readonly create: (
    input: { issue: string; repoPath: string; language: Language }
  ) => Effect.Effect<StoredSession, IssueTrackerError>
  readonly record: (
    id: string,
    input: { audio: Uint8Array; mime: string; durationMs: number; questionId: string | null }
  ) => Effect.Effect<StoredSession, SessionNotFound | BadRequest | NoSpeech | TranscriberError>
  readonly startCapture: (
    id: string,
    questionId: string | null,
    revision: boolean
  ) => Effect.Effect<StoredSession, SessionNotFound | BadRequest | TranscriberError>
  readonly importCapture: (
    id: string,
    captureId?: string
  ) => Effect.Effect<StoredSession, SessionNotFound | BadRequest | NoSpeech | TranscriberError>
  readonly cancelCapture: (id: string) => Effect.Effect<StoredSession, SessionNotFound>
  readonly note: (
    id: string,
    text: string,
    questionId: string | null
  ) => Effect.Effect<StoredSession, SessionNotFound | BadRequest>
  readonly startAgent: (
    id: string,
    kind: "grilling" | "drafting",
    ask?: GrillAsk
  ) => Effect.Effect<StoredSession, SessionNotFound>
  readonly saveDraft: (id: string, draft: Draft) => Effect.Effect<StoredSession, SessionNotFound | BadRequest>
  readonly revise: (id: string, instruction: string) => Effect.Effect<StoredSession, SessionNotFound | BadRequest>
  readonly reviseRecording: (
    id: string,
    input: { audio: Uint8Array; mime: string; durationMs: number }
  ) => Effect.Effect<StoredSession, SessionNotFound | BadRequest | NoSpeech | TranscriberError>
  readonly skip: (id: string, questionId: string) => Effect.Effect<StoredSession, SessionNotFound>
  readonly finishQuestion: (
    id: string,
    questionId: string
  ) => Effect.Effect<StoredSession, SessionNotFound | BadRequest>
  readonly editSegment: (
    id: string,
    segmentId: string,
    text: string
  ) => Effect.Effect<StoredSession, SessionNotFound | BadRequest>
  readonly updateDecision: (
    id: string,
    decisionId: string,
    change: { text: string; status: DecisionStatus }
  ) => Effect.Effect<StoredSession, SessionNotFound | BadRequest>
  readonly setLanguage: (id: string, language: Language) => Effect.Effect<StoredSession, SessionNotFound>
  readonly publish: (id: string) => Effect.Effect<StoredSession, SessionNotFound | BadRequest | IssueTrackerError>
}>()("refinements/Refinements") {
  static readonly layerNoDeps = Layer.effect(
    Refinements,
    Effect.gen(function*() {
      const store = yield* SessionStore
      const trackers = yield* ActiveTracker
      const preferences = yield* Preferences
      const launch = yield* Launch
      const demo = yield* DemoMode
      const transcriber = yield* Transcriber
      const claude = yield* Claude
      const path = yield* Path.Path
      const withSnippets = yield* makeWithSnippets
      const defaultRepoPath = yield* Config.String("REPO_PATH").pipe(Config.withDefault(""))
      const home = yield* Config.String("HOME").pipe(Config.withDefault("~"))
      const oneAgentRunPerSession = yield* FiberMap.make<string>()

      const now = Effect.map(Effect.clockWith((clock) => clock.currentTimeMillis), (ms) => new Date(ms).toISOString())

      const hostOf = (session: StoredSession) => URL.parse(session.issue.webUrl)?.host.toLowerCase() ?? ""
      const here = (tracker: IssueTracker["Service"]) => (session: StoredSession) =>
        session.issue.provider === tracker.provider && hostOf(session) === tracker.host.toLowerCase()

      const isSameLocalDay = (iso: string | null, today: string) =>
        iso !== null && new Date(iso).toDateString() === new Date(today).toDateString()

      const withSegment = Effect.fnUntraced(function*(
        session: StoredSession,
        said: {
          text: string
          durationMs: number
          questionId: string | null
          speakers?: ReadonlyArray<string>
          captureId?: string
          revision?: boolean
        }
      ) {
        const segment: Segment = {
          id: yield* store.newId,
          at: yield* now,
          kind: said.revision ? "revision" : said.questionId ? "answer" : "discussion",
          questionId: said.questionId,
          text: said.text,
          durationMs: said.durationMs,
          ...(said.speakers && said.speakers.length > 0 ? { speakers: said.speakers } : {}),
          ...(said.captureId === undefined ? {} : { captureId: said.captureId })
        }
        return { ...session, transcript: [...session.transcript, segment] }
      })

      const addSegment = (id: string, text: string, durationMs: number, questionId: string | null) =>
        store.update(id, (session) => withSegment(session, { text, durationMs, questionId }))

      const captureTitle = (session: StoredSession, questionId: string | null, revision: boolean) => {
        const what = revision
          ? "change to the ticket"
          : questionId === null
          ? "discussion"
          : `answer ${session.questions.findIndex((q) => q.id === questionId) + 1}`
        return `Refinement ${reference(session.issue)} · ${what}`
      }

      const recordsElsewhere = new BadRequest({
        message: "Recording happens in Biscotti: press record to start it there."
      })
      const recordsHere = new BadRequest({ message: "Hex transcribes what the browser records." })

      const appendActivity = (id: string) => (line: string) =>
        store.update(id, (session) => ({
          ...session,
          agent: { ...session.agent, activity: [...session.agent.activity, line].slice(-8) }
        })).pipe(Effect.ignore)

      const withNewDecisions = (s: StoredSession, found: GrillOutput["decisions"]) =>
        Effect.gen(function*() {
          const bare = (ref: string | null, prefix: string) =>
            ref === null ? null : ref.trim().replace(new RegExp(`^${prefix}:`), "")
          const comment = (n: number | null): CommentSource | null => {
            const c = n === null ? undefined : s.issue.comments[n - 1]
            return c ? { author: c.author, at: c.at ?? null, url: c.url ?? null } : null
          }
          const fromEarlierRefinement = (n: number | null) => {
            const c = n === null ? undefined : s.issue.comments[n - 1]
            return c === undefined || isEarlierRefinement(c)
          }
          let decisions = [...decisionsOf(s)]
          const currentHead = (id: string | null) => {
            const seen = new Set<string>()
            let head = decisions.find((d) => d.id === id)
            while (head !== undefined && head.replacedBy !== null && !seen.has(head.id)) {
              seen.add(head.id)
              const next = decisions.find((d) => d.id === head!.replacedBy && d.status === "accepted")
              if (next === undefined) break
              head = next
            }
            return head
          }
          for (const d of found) {
            if (d.decision.trim() === "") continue
            if (d.comment !== null && fromEarlierRefinement(d.comment)) continue
            const questionId = bare(d.question, "q")
            const fromComment = comment(d.comment)
            if (
              fromComment && decisions.some((e) => e.fromComment !== null && sameComment(e.fromComment, fromComment))
            ) {
              continue
            }
            const differs = comment(d.differsFromComment)
            const decision: Decision = {
              id: yield* store.newId,
              text: d.decision.trim(),
              questionId: s.questions.some((q) => q.id === questionId) ? questionId : null,
              fromComment,
              differsFrom: differs ? { comment: differs, note: d.differsNote?.trim() ?? "" } : null,
              replacedBy: null,
              status: fromComment ? "proposed" : "accepted"
            }
            const replaced = currentHead(bare(d.replaces, "d"))
            const replaces = replaced !== undefined && replaced.status !== "rejected" ? replaced.id : null
            decisions = [
              ...decisions.map((old) => (old.id === replaces ? { ...old, replacedBy: decision.id } : old)),
              decision
            ]
          }
          return decisions
        })

      const grill = (id: string, ask: GrillAsk) =>
        Effect.gen(function*() {
          const current = yield* store.load(id)
          const cursor = current.transcript.length
          const { agentSessionId, output } = yield* claude.grill(current, ask, appendActivity(id))
          const codeRefs = yield* Effect.forEach(output.questions, (q) => withSnippets(current.repoPath, q.codeRefs))
          return yield* store.update(id, (s) =>
            Effect.gen(function*() {
              const round = Math.max(0, ...s.questions.map((q) => q.round)) + 1
              const questions = yield* Effect.forEach(output.questions, (q, index) =>
                Effect.map(store.newId, (qid): Question => ({
                  id: qid,
                  round,
                  text: q.question,
                  why: q.why,
                  codeRefs: codeRefs[index] ?? [],
                  explanation: q.explanation,
                  status: "open"
                })))
              return {
                ...s,
                questions: [...s.questions, ...questions],
                decisions: yield* withNewDecisions(s, output.decisions),
                agentSessionId,
                agentCursor: cursor,
                agent: {
                  status: "idle" as const,
                  activity: [],
                  error: null,
                  startedAt: null,
                  checklist: CHECKLIST.map(({ key }) => ({
                    key,
                    clear: output.checklist[key].clear,
                    note: output.checklist[key].note.trim()
                  }))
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
            draftDecisions: decisionSnapshot(current),
            agentSessionId,
            agent: { ...s.agent, status: "idle" as const, activity: [], error: null, startedAt: null }
          }))
        })

      const revised = (id: string, instruction: string) =>
        Effect.gen(function*() {
          const current = yield* store.load(id)
          const { agentSessionId, output } = yield* claude.revise(current, instruction, appendActivity(id))
          return yield* store.update(id, (s) => ({
            ...s,
            draft: output,
            draftDecisions: decisionSnapshot(current),
            agentSessionId,
            agent: { ...s.agent, status: "idle" as const, activity: [], error: null, startedAt: null }
          }))
        })

      const inBackground = <E>(id: string, kind: string, work: Effect.Effect<unknown, E>) =>
        FiberMap.run(
          oneAgentRunPerSession,
          id,
          work.pipe(
            Effect.tapCause((cause) => Effect.logError(`The agent failed ${kind}`, cause)),
            Effect.catchCause((cause) => {
              const failure = cause.reasons.find((r) => r._tag === "Fail")
              const message = failure && failure._tag === "Fail" && Predicate.hasProperty(failure.error, "message") &&
                  Predicate.isString(failure.error.message)
                ? failure.error.message
                : "The agent stopped unexpectedly."
              return store.update(id, (s) => ({
                ...s,
                agent: { ...s.agent, status: "failed" as const, activity: [], error: message, startedAt: null }
              })).pipe(Effect.ignore)
            })
          ),
          { onlyIfMissing: true }
        )

      const ticketToChange = (session: StoredSession) =>
        session.publishedAt !== null
          ? Effect.fail(new BadRequest({ message: "This ticket is already published." }))
          : session.draft === null
          ? Effect.fail(new BadRequest({ message: "Write the ticket first." }))
          : isBusy(session.agent)
          ? Effect.fail(new BadRequest({ message: "Claude is still working on the ticket." }))
          : Effect.succeed(session)

      const revise = Effect.fn("Refinements.revise")(function*(
        id: string,
        instruction: string,
        said: { durationMs: number; speakers?: ReadonlyArray<string>; captureId?: string } = { durationMs: 0 }
      ) {
        const text = instruction.trim()
        if (text === "") return yield* new BadRequest({ message: "Say or type what to change first." })
        yield* ticketToChange(yield* store.load(id))
        const startedAt = yield* now
        const started = yield* store.update(id, (s) =>
          Effect.map(
            withSegment(s, { ...said, text, questionId: null, revision: true }),
            (withInstruction): StoredSession => ({
              ...withInstruction,
              agent: { ...s.agent, status: "revising", activity: [], error: null, startedAt }
            })
          ))
        yield* inBackground(id, "revising", revised(id, text))
        return started
      })

      const startAgent = Effect.fn("Refinements.startAgent")(function*(
        id: string,
        kind: "grilling" | "drafting",
        ask: GrillAsk = "next"
      ) {
        const session = yield* store.load(id)
        if (isBusy(session.agent)) return session
        const startedAt = yield* now
        const started = yield* store.update(id, (s) => ({
          ...s,
          questions: s.questions.map((q) =>
            q.status !== "open"
              ? q
              : {
                ...q,
                status: s.transcript.some((t) => t.questionId === q.id)
                  ? "answered" as const
                  : "skipped" as const
              }
          ),
          agent: { ...s.agent, status: kind, activity: [], error: null, startedAt }
        }))
        yield* inBackground(id, kind, kind === "grilling" ? grill(id, ask) : draft(id))
        return started
      })

      const startNextRoundOnceAllAnswered = (session: StoredSession) => {
        const roundDone = session.questions.length > 0 && session.questions.every((q) => q.status !== "open")
        return roundDone && session.agent.status === "idle" && session.draft === null
          ? startAgent(session.id, "grilling")
          : Effect.succeed(session)
      }

      const setup = Effect.all({
        active: trackers.recheck,
        logins: trackers.logins,
        claude: claude.status,
        transcriberStatus: transcriber.probe,
        language: preferences.language
      }, { concurrency: "unbounded" }).pipe(
        Effect.map(({ active: { choice, tracker }, claude, language, logins, transcriberStatus }): Setup => ({
          demo,
          settingsFile: launch.settingsFile,
          tracker: {
            provider: tracker.provider,
            host: tracker.host,
            signedIn: tracker.configured,
            chosenBy: choice.chosenBy,
            chosenDetail: choice.chosenDetail,
            ignoredCheckout: launch.ignoredCheckout === null ? null : {
              projectPath: launch.ignoredCheckout.project.projectPath,
              provider: launch.ignoredCheckout.project.provider,
              reason: launch.ignoredCheckout.reason
            },
            logins
          },
          claude,
          transcriber: { engine: transcriber.engine, state: transcriberStatus.state, detail: transcriberStatus.detail },
          language
        })),
        Effect.withSpan("Refinements.setup")
      )

      return Refinements.of({
        config: Effect.all({
          active: trackers.current,
          status: transcriber.status,
          claudeReady: claude.lastKnownReady,
          language: preferences.language
        }, { concurrency: "unbounded" }).pipe(Effect.map(({ active: { tracker }, claudeReady, language, status }) => ({
          provider: tracker.provider,
          trackerConfigured: tracker.configured,
          labels: tracker.labels,
          transcriber: { engine: transcriber.engine, available: status.available, detail: status.detail },
          claudeReady,
          language,
          defaultRepoPath
        }))),

        setup,

        chooseLanguage: (language) => Effect.andThen(preferences.setLanguage(language), setup),

        testMicrophone: Effect.fn("Refinements.testMicrophone")(function*({ audio, mime }) {
          if (transcriber.engine !== "hex") {
            return yield* new BadRequest({
              message: "Biscotti records by itself, so there is no microphone to test here."
            })
          }
          if (audio.byteLength > LONGEST_MICROPHONE_TEST_BYTES) {
            return yield* new BadRequest({ message: "That recording is too long for a microphone test." })
          }
          const text = yield* transcriber.transcribe(audio, mime).pipe(
            Effect.timeoutOrElse({
              duration: "1 minute",
              orElse: () => Effect.fail(new TranscriberError({ message: "Hex took too long." }))
            })
          )
          if (text === "") return yield* new NoSpeech()
          return { text }
        }),

        projects: Effect.fn("Refinements.projects")(function*(search) {
          const { tracker } = yield* trackers.current
          const [found, sessions] = yield* Effect.all([tracker.listProjects(search), store.all], { concurrency: 2 })
          const last = sessions.find(here(tracker))?.issue.projectPath
          return found.map((project) => ({ ...project, lastUsed: project.path === last }))
        }),

        backlog: Effect.fn("Refinements.backlog")(function*(project) {
          if (project === "") return yield* new BadRequest({ message: "Which project?" })
          const { tracker } = yield* trackers.current
          const [candidates, sessions, today, chosen] = yield* Effect.all(
            [tracker.listCandidates(project), store.all, now, preferences.language],
            { concurrency: 2 }
          )
          const inProject = sessions.filter((s) => here(tracker)(s) && s.issue.projectPath === project)
          const latest = inProject.reduce<StoredSession | undefined>(
            (newest, s) => (newest === undefined || s.createdAt > newest.createdAt ? s : newest),
            undefined
          )
          return {
            project,
            label: tracker.labels.toRefine,
            language: latest?.language ?? chosen ?? "nl",
            candidates: candidates.map((c) => ({
              ...c,
              sessionId: inProject.find((s) => s.issue.iid === c.iid && s.publishedAt === null)?.id ?? null
            })),
            refinedToday: inProject
              .filter((s) => isSameLocalDay(s.publishedAt, today))
              .map((s) => ({ iid: s.issue.iid, title: s.issue.title, sessionId: s.id }))
          }
        }),

        triage: Effect.fn("Refinements.triage")(function*(project, language) {
          const { tracker } = yield* trackers.current
          const candidates = yield* tracker.listCandidates(project)
          if (candidates.length === 0) return { suggestion: "", issues: [] }
          const inputs = yield* Effect.forEach(
            candidates,
            (c) =>
              Effect.map(tracker.fetchIssue(`${project}#${c.iid}`), (issue) => ({
                issue,
                blockedBy: c.blockedBy.map((b) => b.reference)
              })),
            { concurrency: 8 }
          )
          const result = yield* claude.triage(inputs, language)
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
          const { tracker } = yield* trackers.current
          const issue = yield* tracker.fetchIssue(input.issue)
          const open = (yield* store.all).find((s) =>
            here(tracker)(s) && reference(s.issue) === reference(issue) && s.publishedAt === null
          )
          if (open) return open
          const requested = input.repoPath.trim()
          const repoPath = requested !== ""
            ? path.resolve(requested.replace(/^~(?=$|\/)/, home))
            : yield* tracker.checkoutProject(issue.projectPath)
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
            decisions: [],
            agent: { status: "idle", activity: [], error: null },
            draft: null,
            publishedAt: null
          })
        }),

        record: Effect.fn("Refinements.record")(function*(id, { audio, durationMs, mime, questionId }) {
          if (transcriber.engine !== "hex") return yield* recordsElsewhere
          yield* store.load(id)
          const text = yield* transcriber.transcribe(audio, mime)
          if (text === "") return yield* new NoSpeech()
          return yield* addSegment(id, text, durationMs, questionId)
        }),

        startCapture: Effect.fn("Refinements.startCapture")(function*(id, questionId, revision) {
          if (transcriber.engine !== "biscotti") return yield* recordsHere
          const session = yield* store.load(id)
          if (session.capture) return session
          if (revision) yield* ticketToChange(session)
          else if (questionId !== null && !session.questions.some((q) => q.id === questionId)) {
            return yield* new BadRequest({ message: "That question isn't part of this session." })
          }
          const title = captureTitle(session, revision ? null : questionId, revision)
          const startedAt = yield* now
          yield* transcriber.start(title)
          const captureId = yield* store.newId
          return yield* store.update(id, (s) =>
            s.capture
              ? s
              : {
                ...s,
                capture: {
                  id: captureId,
                  questionId: revision ? null : questionId,
                  ...(revision ? { revision } : {}),
                  title,
                  startedAt,
                  meetingId: null,
                  stage: "starting",
                  detail: ""
                }
              })
        }),

        importCapture: Effect.fn("Refinements.importCapture")(function*(id, captureId) {
          if (transcriber.engine !== "biscotti") return yield* recordsHere
          const session = yield* store.load(id)
          const capture = session.capture
          if (!capture || (captureId !== undefined && capture.id !== captureId)) return session
          const outcome = yield* transcriber.check(capture)
          const whileStillPending = (f: (s: StoredSession) => StoredSession | Effect.Effect<StoredSession>) =>
            store.update(id, (s) => (s.capture?.id === capture.id ? f(s) : s))
          if (outcome._tag === "Waiting") {
            const unchanged = outcome.stage === capture.stage && outcome.meetingId === capture.meetingId &&
              outcome.detail === capture.detail
            return unchanged ? session : yield* whileStillPending((s) => ({
              ...s,
              capture: { ...capture, stage: outcome.stage, meetingId: outcome.meetingId, detail: outcome.detail }
            }))
          }
          if (outcome._tag === "Gone") {
            yield* whileStillPending((s) => ({ ...s, capture: null }))
            return yield* new TranscriberError({
              message: "That recording was deleted in Biscotti, so there is nothing to import."
            })
          }
          const text = turnsToText(outcome.turns)
          if (text.trim() === "") {
            yield* whileStillPending((s) => ({ ...s, capture: null }))
            return yield* new NoSpeech()
          }
          const speakers = [...new Set(outcome.turns.flatMap((turn) => (turn.speaker === null ? [] : [turn.speaker])))]
          if (capture.revision) {
            yield* whileStillPending((s) => ({ ...s, capture: null }))
            return yield* revise(id, text, { durationMs: outcome.durationMs, speakers, captureId: capture.id })
          }
          return yield* whileStillPending((s) =>
            withSegment({ ...s, capture: null }, {
              text,
              durationMs: outcome.durationMs,
              questionId: capture.questionId,
              speakers,
              captureId: capture.id
            })
          )
        }),

        cancelCapture: (id) => store.update(id, (s) => (s.capture ? { ...s, capture: null } : s)),

        note: Effect.fn("Refinements.note")(function*(id, text, questionId) {
          if (text.trim() === "") return yield* new BadRequest({ message: "Write something first." })
          return yield* addSegment(id, text.trim(), 0, questionId)
        }),

        startAgent,

        saveDraft: Effect.fn("Refinements.saveDraft")(function*(id, draft) {
          yield* ticketToChange(yield* store.load(id))
          return yield* store.update(id, (s) => ({ ...s, draft }))
        }),

        revise: (id, instruction) => revise(id, instruction),

        reviseRecording: Effect.fn("Refinements.reviseRecording")(function*(id, { audio, durationMs, mime }) {
          if (transcriber.engine !== "hex") return yield* recordsElsewhere
          yield* ticketToChange(yield* store.load(id))
          const text = yield* transcriber.transcribe(audio, mime)
          if (text === "") return yield* new NoSpeech()
          return yield* revise(id, text, { durationMs })
        }),

        skip: (id, questionId) =>
          store.update(id, (s) =>
            s.capture?.questionId === questionId ? s : {
              ...s,
              questions: s.questions.map((q) =>
                q.id === questionId && q.status === "open" ? { ...q, status: "skipped" as const } : q
              )
            }).pipe(Effect.flatMap(startNextRoundOnceAllAnswered)),

        finishQuestion: Effect.fn("Refinements.finishQuestion")(function*(id, questionId) {
          const session = yield* store.load(id)
          const question = session.questions.find((q) => q.id === questionId)
          if (question === undefined) {
            return yield* new BadRequest({ message: "That question isn't part of this session." })
          }
          if (question.status !== "open") return session
          if (session.capture?.questionId === questionId) {
            return yield* new BadRequest({ message: "An answer to this question is still on its way from Biscotti." })
          }
          if (!session.transcript.some((s) => s.questionId === questionId)) {
            return yield* new BadRequest({ message: "Answer the question first, or skip it." })
          }
          const finished = yield* store.update(id, (s) => ({
            ...s,
            questions: s.questions.map((q) =>
              q.id === questionId && q.status === "open" ? { ...q, status: "answered" as const } : q
            )
          }))
          return yield* startNextRoundOnceAllAnswered(finished)
        }),

        editSegment: Effect.fn("Refinements.editSegment")(function*(id, segmentId, text) {
          if (text.trim() === "") return yield* new BadRequest({ message: "An answer needs some text." })
          const session = yield* store.load(id)
          if (!session.transcript.some((s) => s.id === segmentId)) {
            return yield* new BadRequest({ message: "That part of the transcript doesn't exist." })
          }
          return yield* store.update(id, (s) => ({
            ...s,
            transcript: s.transcript.map((segment) =>
              segment.id === segmentId ? { ...segment, text: text.trim() } : segment
            )
          }))
        }),

        updateDecision: Effect.fn("Refinements.updateDecision")(function*(id, decisionId, { status, text }) {
          if (text.trim() === "") return yield* new BadRequest({ message: "A decision needs some text." })
          const session = yield* store.load(id)
          const decision = decisionsOf(session).find((d) => d.id === decisionId)
          if (decision === undefined) return yield* new BadRequest({ message: "That decision doesn't exist." })
          if (replacementOf(session, decision) !== undefined) {
            return yield* new BadRequest({
              message: "A later decision replaced this one. Change that one instead."
            })
          }
          return yield* store.update(id, (s) => ({
            ...s,
            decisions: decisionsOf(s).map((d) => (d.id === decisionId ? { ...d, text: text.trim(), status } : d))
          }))
        }),

        setLanguage: (id, language) => store.update(id, (s) => ({ ...s, language })),

        publish: Effect.fn("Refinements.publish")(function*(id) {
          const session = yield* store.load(id)
          if (session.capture) {
            return yield* new BadRequest({
              message:
                "A recording is still on its way from Biscotti. Wait for its transcript, or press “Don't import” first."
            })
          }
          if (session.publishedAt !== null) {
            return yield* new BadRequest({ message: "This ticket is already published." })
          }
          if (!session.draft) return yield* new BadRequest({ message: "Draft the refined ticket first." })
          if (isBusy(session.agent)) {
            return yield* new BadRequest({ message: "Claude is still working on the ticket." })
          }
          const { tracker } = yield* trackers.current
          if (session.issue.provider !== tracker.provider) {
            return yield* new BadRequest({
              message: `This session belongs to ${providerName(session.issue.provider)}, and this instance works with ${
                providerName(tracker.provider)
              }. Set ISSUE_TRACKER=${session.issue.provider} and restart to publish it.`
            })
          }
          if (!here(tracker)(session)) {
            return yield* new BadRequest({
              message: `This session's issue is on ${
                hostOf(session)
              }, and this instance works with ${tracker.host}. Restart it for ${hostOf(session)} to publish it.`
            })
          }
          const { iid, projectPath } = session.issue
          yield* tracker.updateIssue(projectPath, iid, session.draft)
          yield* tracker.addNote(projectPath, iid, transcriptNote(session))
          const at = yield* now
          return yield* store.update(id, (s) => ({ ...s, publishedAt: at }))
        })
      })
    })
  )

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide([SessionStore.layer, ActiveTracker.layer, Preferences.layer, Transcriber.layer, Claude.layer])
  )
}
