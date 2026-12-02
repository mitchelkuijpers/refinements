import { type Capture, recordsByItself, transcriberName, type Turn, turnsOf } from "#domain/Capture"
import { providerName } from "#domain/Provider"
import {
  ApiError,
  type ChecklistLine,
  checklistOf,
  clearCount,
  type CodeRef,
  type CommentSource,
  type Config,
  type Decision,
  decisionsOf,
  DecisionStatus,
  Draft,
  draftDecisionChanges,
  GrillAsk,
  hasChecklist,
  isBusy,
  Language,
  type Question,
  reference,
  replacementOf,
  type Segment,
  type Session,
  SessionsTag,
  shortDate
} from "#domain/Session"
import { GetConfig } from "#queries/GetConfig"
import { GetSession } from "#queries/GetSession"
import { Api } from "#services/Api"
import { Recorder, RecorderError } from "#services/Recorder"
import { Command, Component, Head, Mount, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Layer, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  duration,
  LanguageToggle,
  MicIcon,
  Readiness,
  relativeTime,
  SparkIcon,
  StopIcon
} from "../../components/Bits.ts"
import { explanationDocument } from "../../components/Explanation.ts"
import { Inline, Markdown } from "../../components/Markdown.ts"
import { AppRoute } from "../../routes.ts"

const DISCUSSION = "discussion"
const TICKET = "ticket"
const questionIdOf = (target: string) => (target === DISCUSSION || target === TICKET ? null : target)

const BARS = 48
const SHOWN_FRAGMENTS = 3
const PREVIEW_CHARS = 280
const FRESH_MS = 6000
const CHANGED_MS = 2600
const FOR_DECISIONS = "Update the ticket to follow the decisions that changed since it was written."

export const ApiAction = UiSchema.TaggedEnum({
  Grill: { ask: GrillAsk },
  Draft: {},
  SaveDraft: { draft: Draft },
  Skip: { questionId: Schema.String },
  ChangeLanguage: { language: Language },
  Publish: {},
  Revise: { instruction: Schema.String },
  CancelCapture: { target: Schema.String },
  AddNote: { text: Schema.String, questionId: Schema.NullOr(Schema.String) },
  UpdateDecision: { decisionId: Schema.String, text: Schema.String, status: DecisionStatus },
  FinishQuestion: { questionId: Schema.String },
  EditSegment: { segmentId: Schema.String, text: Schema.String }
})
export type ApiAction = typeof ApiAction.Type

export const SessionPageMessage = UiSchema.TaggedEnum({
  ClickedRecord: { target: Schema.String },
  SucceededStartRecording: {},
  FailedStartRecording: { message: Schema.String, target: Schema.String },
  MeasuredLevel: { level: Schema.Finite, elapsedMs: Schema.Finite },
  ClickedStopRecording: {},
  ClickedCancelRecording: {},
  SucceededTranscribe: { added: Schema.NullOr(Schema.String) },
  FailedTranscribe: { message: Schema.String, target: Schema.String },
  SucceededStartCapture: { captureId: Schema.NullOr(Schema.String) },
  FailedStartCapture: { message: Schema.String, target: Schema.String },
  TickedCapture: { now: Schema.Finite },
  TickedGrill: { now: Schema.Finite },
  CheckedCapture: {},
  FailedCapture: { message: Schema.String, target: Schema.String, captureId: Schema.String },
  ClickedCancelCapture: {},
  ClickedType: { target: Schema.String },
  UpdatedNote: { text: Schema.String },
  SubmittedNote: {},
  ClickedCancelNote: {},
  ClickedGrill: {},
  ClickedWrapUp: {},
  ClickedBackToQuestion: {},
  ClickedAskOpen: {},
  ClickedAnotherRound: {},
  ClickedAddSomething: {},
  ClickedBackToEnd: {},
  ToggledReveal: { area: Schema.Literals(["progress", "counter"]) },
  ClickedSkip: { questionId: Schema.String },
  ClickedNext: { questionId: Schema.String },
  ToggledCode: {},
  ClickedEditSegment: { segmentId: Schema.String, text: Schema.String },
  UpdatedSegmentText: { text: Schema.String },
  SubmittedSegment: {},
  ClickedCancelSegment: {},
  ToggledLanguage: { language: Language },
  ClickedDraft: {},
  ClickedEditSection: { section: Schema.NullOr(Schema.Finite) },
  UpdatedSectionText: { text: Schema.String },
  SubmittedSection: {},
  ClickedCancelSection: {},
  ClickedUpdateForDecisions: {},
  ToggledProposals: {},
  ExpiredChanged: {},
  ClickedPublish: {},
  ToggledIssue: { open: Schema.Boolean },
  SucceededRunAction: { action: Schema.String, added: Schema.NullOr(Schema.String) },
  FailedRunAction: { message: Schema.String, target: Schema.NullOr(Schema.String) },
  ClickedDismissError: {},
  PressedSpace: {},
  PressedEnter: {},
  ClickedDecisionStatus: { decisionId: Schema.String, status: DecisionStatus },
  ClickedEditDecision: { decisionId: Schema.String, text: Schema.String },
  UpdatedDecisionText: { text: Schema.String },
  SubmittedDecision: {},
  ClickedCancelDecision: {},
  ToggledFragment: { segmentId: Schema.String },
  ToggledAllFragments: {},
  ToggledFragmentsPanel: {},
  TimedFresh: { segmentId: Schema.String, until: Schema.Finite },
  ExpiredFresh: { segmentId: Schema.String },
  ReceivedSession: {
    captureId: Schema.NullOr(Schema.String),
    captured: Schema.Array(Schema.Struct({ segmentId: Schema.String, captureId: Schema.String }))
  }
})

const addedDiscussion = (session: Session) => {
  const last = session.transcript.at(-1)
  return last?.kind === "discussion" ? last.id : null
}

const targetOf = (questionId: string | null) => questionId ?? DISCUSSION

export class StartRecording extends Command.Service<StartRecording>()("session/StartRecording", {
  args: { target: Schema.String },
  success: SessionPageMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const recorder = yield* Recorder
    return ({ target }) =>
      recorder.start.pipe(
        Effect.match({
          onSuccess: () => SessionPageMessage.SucceededStartRecording(),
          onFailure: (error: RecorderError) =>
            SessionPageMessage.FailedStartRecording({ message: error.message, target })
        })
      )
  }))
}

export class StopAndTranscribe extends Command.Service<StopAndTranscribe>()("session/StopAndTranscribe", {
  args: { id: Schema.String, target: Schema.String },
  success: SessionPageMessage,
  invalidates: () => [SessionsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const recorder = yield* Recorder
    const api = yield* Api
    return ({ id, target }) =>
      recorder.stop.pipe(
        Effect.flatMap(({ audio, durationMs }) =>
          target === TICKET
            ? api.reviseRecording(id, audio, durationMs)
            : api.uploadRecording(id, audio, durationMs, questionIdOf(target))
        ),
        Effect.match({
          onSuccess: (session) =>
            SessionPageMessage.SucceededTranscribe({ added: target === DISCUSSION ? addedDiscussion(session) : null }),
          onFailure: (error: ApiError | RecorderError) =>
            SessionPageMessage.FailedTranscribe({ message: error.message, target })
        })
      )
  }))
}

const CODE_OPEN_KEY = "refinements:code-open"

const rememberedCodeOpen = () => {
  try {
    return localStorage.getItem(CODE_OPEN_KEY) === "1"
  } catch {
    return false
  }
}

export class RememberCodeOpen extends Command.Service<RememberCodeOpen>()("session/RememberCodeOpen", {
  args: { open: Schema.Boolean }
}) {
  static readonly layer = this.toLayer(Effect.succeed(({ open }) =>
    Effect.sync(() => {
      try {
        localStorage.setItem(CODE_OPEN_KEY, open ? "1" : "0")
      } catch {
        return
      }
    })
  ))
}

export class CancelRecording extends Command.Service<CancelRecording>()("session/CancelRecording", {}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const recorder = yield* Recorder
    return () => recorder.cancel
  }))
}

const discussionCaptureOf = (session: Session) =>
  session.capture && session.capture.questionId === null && !session.capture.revision ? session.capture.id : null

export class StartCapture extends Command.Service<StartCapture>()("session/StartCapture", {
  args: { id: Schema.String, target: Schema.String },
  success: SessionPageMessage,
  invalidates: () => [SessionsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return ({ id, target }) =>
      api.startCapture(id, questionIdOf(target), target === TICKET).pipe(
        Effect.match({
          onSuccess: (session) => SessionPageMessage.SucceededStartCapture({ captureId: discussionCaptureOf(session) }),
          onFailure: (error: ApiError) => SessionPageMessage.FailedStartCapture({ message: error.message, target })
        })
      )
  }))
}

export class ImportCapture extends Command.Service<ImportCapture>()("session/ImportCapture", {
  args: { id: Schema.String, captureId: Schema.String, target: Schema.String },
  success: SessionPageMessage,
  invalidates: () => [SessionsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return ({ captureId, id, target }) =>
      api.importCapture(id, captureId).pipe(
        Effect.match({
          onSuccess: () => SessionPageMessage.CheckedCapture(),
          onFailure: (error: ApiError) =>
            SessionPageMessage.FailedCapture({ message: error.message, target, captureId })
        })
      )
  }))
}

export class RunAction extends Command.Service<RunAction>()("session/RunAction", {
  args: { id: Schema.String, action: ApiAction },
  success: SessionPageMessage,
  invalidates: () => [SessionsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    const perform = (id: string, action: ApiAction): Effect.Effect<Session, ApiError> => {
      switch (action._tag) {
        case "Grill":
          return api.grill(id, action.ask)
        case "Draft":
          return api.draft(id)
        case "SaveDraft":
          return api.saveDraft(id, action.draft)
        case "Skip":
          return api.skipQuestion(id, action.questionId)
        case "ChangeLanguage":
          return api.setLanguage(id, action.language)
        case "Publish":
          return api.publish(id)
        case "Revise":
          return api.revise(id, action.instruction)
        case "CancelCapture":
          return api.cancelCapture(id)
        case "AddNote":
          return api.addNote(id, action.text, action.questionId)
        case "UpdateDecision":
          return api.updateDecision(id, action.decisionId, { text: action.text, status: action.status })
        case "FinishQuestion":
          return api.finishQuestion(id, action.questionId)
        case "EditSegment":
          return api.editSegment(id, action.segmentId, action.text)
      }
    }
    return ({ action, id }) =>
      perform(id, action).pipe(
        Effect.match({
          onSuccess: (session) =>
            SessionPageMessage.SucceededRunAction({
              action: action._tag,
              added: action._tag === "AddNote" && action.questionId === null ? addedDiscussion(session) : null
            }),
          onFailure: (error) =>
            SessionPageMessage.FailedRunAction({
              message: error.message,
              target: action._tag === "AddNote"
                ? targetOf(action.questionId)
                : action._tag === "CancelCapture"
                ? action.target
                : action._tag === "Revise"
                ? TICKET
                : null
            })
        })
      )
  }))
}

const SessionPageModel = Schema.Struct({
  recording: Schema.NullOr(Schema.Struct({ target: Schema.String, live: Schema.Boolean })),
  levels: Schema.Array(Schema.Finite),
  elapsedMs: Schema.Finite,
  transcribing: Schema.NullOr(Schema.String),
  starting: Schema.NullOr(Schema.String),
  checking: Schema.Boolean,
  checkedAt: Schema.Finite,
  now: Schema.Finite,
  composing: Schema.NullOr(Schema.String),
  note: Schema.String,
  editingSection: Schema.NullOr(Schema.Struct({ section: Schema.NullOr(Schema.Finite), text: Schema.String })),
  revisingFrom: Schema.NullOr(Draft),
  changed: Schema.Array(Schema.String),
  proposalsOpen: Schema.Boolean,
  issueOpen: Schema.NullOr(Schema.Boolean),
  codeOpen: Schema.Boolean,
  editingSegment: Schema.NullOr(Schema.Struct({ id: Schema.String, text: Schema.String })),
  finishing: Schema.NullOr(Schema.String),
  editingDecision: Schema.NullOr(Schema.Struct({ id: Schema.String, text: Schema.String })),
  fresh: Schema.Array(Schema.Struct({
    segmentId: Schema.String,
    until: Schema.NullOr(Schema.Finite),
    phase: Schema.Literals(["new", "restored", "resumed"])
  })),
  ownCaptures: Schema.Array(Schema.String),
  sawSession: Schema.Boolean,
  grillStarted: Schema.Boolean,
  askedGrill: Schema.NullOr(Schema.Finite),
  wrapUp: Schema.Boolean,
  talkMore: Schema.Boolean,
  revealed: Schema.NullOr(Schema.Literals(["progress", "counter"])),
  expandedFragments: Schema.Array(Schema.String),
  allFragments: Schema.Boolean,
  fragmentsOpen: Schema.Boolean,
  error: Schema.NullOr(Schema.Struct({
    message: Schema.String,
    target: Schema.NullOr(Schema.String),
    captureId: Schema.NullOr(Schema.String)
  }))
})
type Model = typeof SessionPageModel.Type

const SessionPageDef = Html.component({
  name: "SessionPage",
  props: Schema.Struct({ id: Schema.String }),
  model: SessionPageModel,
  message: SessionPageMessage,
  queries: {
    session: {
      query: GetSession,
      args: ({ props }) => ({ id: props.id }),
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? SessionPageMessage.ReceivedSession({
            captureId: discussionCaptureOf(result.value),
            captured: discussionOf(result.value).flatMap((s) =>
              s.captureId === undefined ? [] : [{ segmentId: s.id, captureId: s.captureId }]
            )
          })
          : undefined
    },
    config: { query: GetConfig, args: () => ({}) }
  },
  restore: (model) => ({
    ...model,
    askedGrill: null,
    finishing: null,
    revealed: null,
    changed: [],
    fresh: model.fresh.map((m) => ({ ...m, phase: "restored" as const }))
  })
})

const CHECK_EVERY_MS = 2000

const captureTargetOf = (capture: Capture) => (capture.revision ? TICKET : capture.questionId ?? DISCUSSION)

const run = (id: string, action: ApiAction) => RunAction.make({ id, action })

const sessionOf = ($: { readonly queries: { readonly session: AsyncResult.AsyncResult<Session, ApiError> } }) =>
  AsyncResult.isSuccess($.queries.session) ? $.queries.session.value : null

const engineOf = ($: { readonly queries: { readonly config: AsyncResult.AsyncResult<Config, ApiError> } }) =>
  AsyncResult.isSuccess($.queries.config)
    ? $.queries.config.value.transcriber.engine
    : AsyncResult.isFailure($.queries.config)
    ? "hex"
    : null

const discussionOf = (session: Session) => session.transcript.filter((s) => s.kind === "discussion")

type Mark = Model["fresh"][number]

const marked = (marks: ReadonlyArray<Mark>, segmentId: string): ReadonlyArray<Mark> =>
  marks.some((m) => m.segmentId === segmentId) ? marks : [...marks, { segmentId, until: null, phase: "new" }]

const markedOf = (model: Model, session: Session) =>
  discussionOf(session).flatMap((segment) => {
    const mark = model.fresh.find((m) => m.segmentId === segment.id)
    return mark === undefined ? [] : [{ segment, mark }]
  })

const freshIdsOf = (model: Model, session: Session) =>
  markedOf(model, session).filter(({ mark }) => mark.phase !== "restored").map(({ segment }) => segment.id)

const announcedOf = (model: Model, session: Session) =>
  markedOf(model, session).filter(({ mark }) => mark.phase === "new").map(({ segment }) => segment)

const grillEverStarted = (model: Model, session: Session) =>
  model.grillStarted || session.questions.length > 0 || session.agent.status === "grilling" ||
  session.agent.status === "failed" || session.draft !== null

const recordingBusy = (model: Model, session: Session) =>
  model.recording !== null || model.transcribing !== null || model.starting !== null || !!session.capture

const waitingForGrill = (model: Model, session: Session) =>
  session.agent.status === "grilling" ||
  (model.askedGrill === session.questions.length && session.agent.status === "idle")

type Screen = "talk" | "wait" | "question" | "end" | "steps" | "writing" | "ticket" | "done"

const screenOf = (model: Model, session: Session): Screen => {
  if (session.publishedAt !== null) return "done"
  if (session.draft !== null) return "ticket"
  if (session.agent.status === "drafting") return "writing"
  if (!grillEverStarted(model, session) || model.talkMore) return "talk"
  if (waitingForGrill(model, session)) return "wait"
  if (currentQuestion(session) !== undefined && !model.wrapUp) return "question"
  if (session.agent.status === "failed" || (session.questions.length === 0 && !hasChecklist(session))) return "steps"
  return "end"
}

const writingFirstDraft = (session: Session) => session.agent.status === "drafting" && session.draft === null

const errorOf = (model: Model, session: Session) => {
  const error = model.error
  if (error === null) return null
  const imported = error.captureId !== null && session.transcript.some((s) => s.captureId === error.captureId)
  return imported ? null : error
}

const failed = (message: string, target: string | null, captureId: string | null = null) => ({
  error: { message, target, captureId }
})

const issueOpenOf = (model: Model, session: Session) => model.issueOpen ?? session.questions.length === 0

const startRecording = (target: string) =>
  SessionPageDef.update(($) =>
    $.model.recording !== null || $.model.transcribing !== null
      ? $.model
      : $.evolve({
        recording: { target, live: false },
        levels: [],
        elapsedMs: 0,
        error: null,
        composing: null
      }).run(StartRecording.make({ target }))
  )

const startCapture = (target: string) =>
  SessionPageDef.update(($) => {
    const session = sessionOf($)
    if (session === null || session.capture || $.model.starting !== null) return $.model
    return $.evolve({ starting: target, error: null }).run(StartCapture.make({ id: $.props.id, target }))
  })

const record = (target: string) =>
  SessionPageDef.update(($) => {
    const engine = engineOf($)
    if (engine === null) return $.model
    return $.combine(recordsByItself(engine) ? startCapture(target) : startRecording(target))
  })

const finish = (questionId: string) =>
  SessionPageDef.update(($) => {
    const session = sessionOf($)
    if (session === null || $.model.finishing !== null || recordingBusy($.model, session)) return $.model
    const startsNextRound = lastOpen(session, questionId) && session.agent.status === "idle" && session.draft === null
    return $.evolve({
      finishing: questionId,
      editingSegment: null,
      error: null,
      askedGrill: startsNextRound ? session.questions.length : $.model.askedGrill
    }).run(run($.props.id, ApiAction.FinishQuestion({ questionId })))
  })

const grill = (ask: GrillAsk) =>
  SessionPageDef.update(($) => {
    const session = sessionOf($)
    if (session === null || recordingBusy($.model, session) || waitingForGrill($.model, session)) return $.model
    return $.evolve({
      error: null,
      grillStarted: true,
      talkMore: false,
      revealed: null,
      askedGrill: session.questions.length
    }).run(run($.props.id, ApiAction.Grill({ ask })))
  })

const stopRecording = SessionPageDef.update(($) => {
  const recording = $.model.recording
  if (recording === null || !recording.live) return $.model
  return $.evolve({
    recording: null,
    transcribing: recording.target,
    revisingFrom: recording.target === TICKET ? sessionOf($)?.draft ?? null : $.model.revisingFrom
  }).run(StopAndTranscribe.make({ id: $.props.id, target: recording.target }))
})

const revise = (instruction: string) =>
  SessionPageDef.update(($) => {
    const session = sessionOf($)
    if (session === null || session.draft === null || isBusy(session.agent) || instruction.trim() === "") {
      return $.model
    }
    return $.evolve({ error: null, revisingFrom: session.draft, changed: [], composing: null, note: "" })
      .run(run($.props.id, ApiAction.Revise({ instruction: instruction.trim() })))
  })

const view = SessionPageDef.view((h, model) =>
  AsyncResult.match(h.queries.session, {
    onInitial: () => h.div.class("loading-page").children(h.span.class("spinner"), "Opening session…"),
    onFailure: () =>
      h.div.class("empty").children(
        h.h1.class("display small").children("This session doesn't exist."),
        h.a.class("button").attr("href", AppRoute.Home.href()).children("Back to start")
      ),
    onSuccess: ({ value: session }) => SessionView(h, model, session)
  })
)

const SessionView = SessionPageDef.fragment((h, model: Model, session: Session) => {
  const screen = screenOf(model, session)
  const current = currentQuestion(session)
  const error = errorOf(model, session)
  const inlineError = (error?.target === DISCUSSION && (screen === "talk" || screen === "steps")) ||
    (error?.target === TICKET && screen === "ticket")
  return h.div.class(
    "session",
    screen === "talk" && "talk",
    (screen === "wait" || screen === "end" || screen === "writing" || screen === "done") && "waiting",
    screen === "question" && "asking",
    screen === "ticket" && "ticketing"
  ).onMount(
    ListenForKeys({
      enabled: model.composing === null && model.editingSection === null && model.editingDecision === null &&
        model.editingSegment === null
    }).pipe(Mount.map((key) => key === "space" ? SessionPageMessage.PressedSpace() : SessionPageMessage.PressedEnter()))
  ).children(
    h.div.class("visually-hidden").attrs({
      "aria-live": "polite",
      "aria-relevant": "additions",
      "aria-atomic": "false"
    }).children(
      announcedOf(model, session).map((segment) =>
        h.p.key(segment.id).children(`Added to the discussion: ${segment.text.slice(0, 120)}`)
      )
    ),
    screen === "steps" &&
      h.header.class("session-header").children(
        h.div.class("session-heading").children(
          BackLink(h, session),
          IssueLink(h, session, reference(session.issue)),
          h.h1.class("session-title").children(session.issue.title)
        ),
        h.div.class("session-meta").children(
          LanguageToggle(h, session.language, (language) => SessionPageMessage.ToggledLanguage({ language })),
          Readiness(h, clearCount(session), checklistOf(session).length, "large")
        )
      ),
    error !== null && !inlineError &&
      h.div.class("banner error").attr("role", "alert").children(
        h.span(error.message),
        h.button.class("link").attr("type", "button").on("click", SessionPageMessage.ClickedDismissError()).children(
          "Dismiss"
        )
      ),
    session.agent.status === "failed" && session.agent.error !== null &&
      h.div.class("banner error").attr("role", "alert").children(
        h.span(`Claude stopped: ${session.agent.error}`)
      ),
    screen === "talk"
      ? TalkStep(h, model, session, inlineError ? error.message : null)
      : screen === "wait" || screen === "writing"
      ? GrillWait(h, model, session)
      : screen === "ticket" && session.draft !== null
      ? TicketScreen(h, model, session, session.draft, inlineError ? error.message : null)
      : screen === "done"
      ? TicketDone(h, session)
      : screen === "question" && current !== undefined
      ? QuestionScreen(h, model, session, current)
      : screen === "end"
      ? GrillEnd(h, model, session, current)
      : GrillSteps(h, model, session, inlineError ? error.message : null)
  )
})

const BackLink = SessionPageDef.fragment((h, session: Session) =>
  h.a.class("back").attr("href", AppRoute.Repo.href({ params: { "*": session.issue.projectPath } })).children(
    `← ${session.issue.projectPath.split("/").at(-1)}`
  )
)

const IssueLink = SessionPageDef.fragment((h, session: Session, label: string) =>
  h.a.class("ref").attrs({ href: session.issue.webUrl, target: "_blank", rel: "noreferrer" }).children(label, " ↗")
)

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

const elapsedOf = (model: Model, session: Session) => {
  const startedAt = session.agent.status === "grilling" || session.agent.status === "drafting"
    ? session.agent.startedAt ?? null
    : null
  if (startedAt === null) return model.askedGrill === null ? "" : duration(0)
  return model.now === 0 ? "" : duration(Math.max(0, model.now - new Date(startedAt).getTime()))
}

const GrillWait = SessionPageDef.fragment((h, model: Model, session: Session) => {
  const latest = session.agent.activity.at(-1)
  const previous = session.agent.activity.at(-2)
  const comments = session.issue.comments.length
  const fragments = discussionOf(session).length
  return h.div.class("grill-wait").children(
    h.div.class("talk-crumbs").children(
      h.span.children(BackLink(h, session), " · ", IssueLink(h, session, `#${session.issue.iid}`))
    ),
    h.div.class("grill-wait-center").attr("aria-busy", "true").children(
      h.p.class("grill-wait-issue").children("Refining ", h.strong(session.issue.title)),
      h.div.class("grill-wait-spinner").attr("aria-hidden", "true"),
      h.h1.class("grill-wait-title").children(
        writingFirstDraft(session)
          ? "Claude is writing the ticket"
          : session.questions.length === 0
          ? "Claude is reading the code"
          : "Claude is digging into your answers"
      ),
      h.p.class("grill-wait-status").attr("aria-live", "polite").children(
        previous !== undefined && previous !== latest &&
          h.span.key(`line:${previous}`).class("leaving").attr("aria-hidden", "true").children(previous),
        h.span.key(`line:${latest ?? ""}`).class("current").children(latest ?? "Getting started…")
      ),
      session.questions.length > 0 && hasChecklist(session)
        ? h.ul.class("grill-wait-checklist").attr("aria-label", "Where the ticket stands").children(
          checklistOf(session).map((item) =>
            h.li.key(item.key).class(item.clear ? "clear" : "open").children(
              h.span.attr("aria-hidden", "true").children(item.clear ? "✓ " : "? "),
              h.span.class("visually-hidden").children(item.clear ? "Clear: " : "Open: "),
              item.label
            )
          )
        )
        : h.ul.class("grill-wait-sources").attr("aria-label", "What Claude works from").children(
          h.li.children("The issue"),
          comments > 0 && h.li.children(plural(comments, "comment", "comments")),
          fragments > 0 && h.li.children(plural(fragments, "fragment", "fragments"))
        )
    ),
    h.p.class("grill-wait-elapsed").children(elapsedOf(model, session))
  )
})

const NUMBERS = ["no", "one", "two", "three", "four", "five"]
const inWords = (count: number) => NUMBERS[count] ?? String(count)
const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`

const GrillEnd = SessionPageDef.fragment((h, model: Model, session: Session, current: Question | undefined) => {
  const items = checklistOf(session)
  const open = items.filter((i) => !i.clear)
  const ready = open.length === 0
  const busy = h.isRunning(RunAction) || recordingBusy(model, session)
  const these = open.length === 1 ? "this one" : `these ${inWords(open.length)}`
  return h.div.class("grill-end").children(
    h.div.class("talk-crumbs").children(
      h.span.children(BackLink(h, session), " · ", IssueLink(h, session, `#${session.issue.iid}`))
    ),
    h.div.class("grill-end-center").children(
      h.p.class("grill-wait-issue").children(h.strong(session.issue.title)),
      Readiness(h, items.length - open.length, items.length, "large"),
      h.h1.class("grill-end-title").children(
        ready
          ? "Ready to write"
          : `${capitalized(inWords(open.length))} ${open.length === 1 ? "thing is" : "things are"} still open`
      ),
      h.p.class("grill-end-sub").children(
        ready
          ? current === undefined
            ? "Claude has no more questions. This is what the ticket will say."
            : "Everything is clear. This is what the ticket will say."
          : `Write the ticket now and ${
            open.length === 1 ? "it ends" : "these end"
          } up under "Open questions", or let Claude ask about just ${these}.`
      ),
      h.ul.class("grill-end-list").attr("aria-label", "Where the ticket stands").children(
        items.map((item) => ChecklistRow(h, item))
      ),
      ready
        ? h.div.class("grill-end-actions").children(
          h.button.class("button primary large").attr("type", "button").disabled(busy)
            .on("click", SessionPageMessage.ClickedDraft()).children("Write the ticket →"),
          h.div.class("grill-end-links").children(
            h.button.class("link").attr("type", "button").disabled(busy)
              .on("click", SessionPageMessage.ClickedAddSomething()).children("Add something"),
            h.button.class("link").attr("type", "button").disabled(busy)
              .on("click", SessionPageMessage.ClickedAnotherRound()).children("Ask Claude for another round")
          )
        )
        : h.div.class("grill-end-actions").children(
          h.div.class("grill-end-row").children(
            h.button.class("button primary large").attr("type", "button").disabled(busy)
              .on("click", SessionPageMessage.ClickedAskOpen()).children(`Ask about ${these} →`),
            h.button.class("button large").attr("type", "button").disabled(busy)
              .on("click", SessionPageMessage.ClickedDraft()).children("Write the ticket anyway")
          )
        ),
      current !== undefined &&
        h.button.class("link grill-end-back").attr("type", "button")
          .on("click", SessionPageMessage.ClickedBackToQuestion()).children("Back to the question")
    )
  )
})

const ChecklistRow = SessionPageDef.fragment((h, item: ChecklistLine) =>
  h.li.key(item.key).class(item.clear ? "clear" : "open").children(
    h.span.class("grill-end-mark").attr("aria-hidden", "true").children(item.clear ? "✓" : "?"),
    h.span.children(
      h.strong(item.label),
      h.span.class("visually-hidden").children(item.clear ? ", clear" : ", still open"),
      h.span.class("grill-end-note").children(
        item.note !== "" ? item.note : item.clear ? "Clear." : "Not talked about yet."
      )
    )
  )
)

const GrillSteps = SessionPageDef.fragment((h, model: Model, session: Session, inlineError: string | null) => {
  const open = session.questions.filter((q) => q.status === "open")
  const rounds = [...new Set(session.questions.map((q) => q.round))].sort((a, b) => b - a)
  return h.div.class("session-grid").children(
    h.aside.class("context-column").children(
      IssuePanel(h, session, issueOpenOf(model, session)),
      DecisionsPanel(h, model, session),
      TranscriptPanel(h, session)
    ),
    h.main.class("stage-column").children(
      DiscussionStage(h, model, session, inlineError),
      h.section.class("grill").children(
        h.div.class("section-head").children(
          h.h2.class("section-title").children("The grill")
        ),
        GrillPrompt(h, session, open.length, recordingBusy(model, session)),
        rounds.map((round) =>
          h.div.key(`round-${round}`).class("round").children(
            h.p.class("round-label").children(`Round ${round}`),
            session.questions.filter((q) => q.round === round).map((q, index) =>
              QuestionCard(h, model, session, q, index + 1)
            )
          )
        )
      ),
      DraftPrompt(h, session, isBusy(session.agent) || recordingBusy(model, session))
    )
  )
})

const TalkStep = SessionPageDef.fragment((h, model: Model, session: Session, inlineError: string | null) => {
  const fragments = [...discussionOf(session)].reverse()
  const count = fragments.length
  const label = count > 0 ? "Keep talking" : "Start talking"
  const busy = recordingBusy(model, session)
  const composing = model.composing === DISCUSSION
  const canType = !composing && model.recording === null
  const pickLanguage = (language: Language) => SessionPageMessage.ToggledLanguage({ language })
  return h.div.class("talk-grid").children(
    h.article.class("talk-issue").children(
      h.div.class("talk-crumbs").children(
        h.span.children(BackLink(h, session), " · ", IssueLink(h, session, `#${session.issue.iid}`)),
        h.div.class("talk-lang narrow-only").children(LanguageToggle(h, session.language, pickLanguage, false, true))
      ),
      h.h1.class("talk-title").children(session.issue.title),
      IssueBody(h, session)
    ),
    h.aside.class("talk-side", model.fragmentsOpen && "fragments-open").attr("aria-label", "Talk it through")
      .children(
        h.div.class("talk-lang wide-only").children(LanguageToggle(h, session.language, pickLanguage, false, true)),
        h.div.class("talk-recorder").children(
          Recorder_(h, model, session, DISCUSSION, label, false, TalkHint(h, fragments[0], composing)),
          busy && canType && TypeNote(h, "talk-type-busy wide-only", "type a note")
        ),
        h.div.class("talk-panels").children(
          inlineError !== null && RecorderAlert(h, inlineError),
          NoteComposer(h, model, DISCUSSION, "Type what was said…"),
          h.div.class("talk-fragments").attr("id", "talk-fragments").children(
            DiscussionFragments(h, model, session, fragments, false)
          )
        ),
        h.div.class("talk-actions").children(
          canType && (count > 0 || busy) && TypeNote(h, "talk-type narrow-only", "Type"),
          count > 0 &&
            h.button.class("talk-count narrow-only").attrs({
              type: "button",
              "aria-expanded": model.fragmentsOpen ? "true" : "false",
              "aria-controls": "talk-fragments"
            }).on("click", SessionPageMessage.ToggledFragmentsPanel()).children(
              `${count} ${count === 1 ? "fragment" : "fragments"} ${model.fragmentsOpen ? "▾" : "▴"}`
            ),
          model.talkMore &&
            h.button.class("link talk-back").attr("type", "button").on("click", SessionPageMessage.ClickedBackToEnd())
              .children("Back to the checklist"),
          h.button.class("button talk-grill", count > 0 && "primary").attr("type", "button").disabled(busy)
            .on("click", SessionPageMessage.ClickedGrill()).children("Grill us →")
        )
      )
  )
})

const TypeNote = SessionPageDef.fragment((h, className: string, text: string) =>
  h.button.class("link", className).attr("type", "button")
    .on("click", SessionPageMessage.ClickedType({ target: DISCUSSION })).children(text)
)

const TalkHint = SessionPageDef.fragment((h, latest: Segment | undefined, composing: boolean) => [
  latest !== undefined && h.span.class("talk-last").children(`“${latest.text}”`),
  !composing &&
  h.span.class("talk-hint").children("or press ", h.kbd.children("space"), " · ", TypeNote(h, "", "type a note"))
])

const RecorderAlert = SessionPageDef.fragment((h, message: string) =>
  h.div.class("banner error recorder-error").attr("role", "alert").children(
    h.span(message),
    h.button.class("link").attr("type", "button").on("click", SessionPageMessage.ClickedDismissError()).children(
      "Dismiss"
    )
  )
)

const IssuePanel = SessionPageDef.fragment((h, session: Session, open: boolean) =>
  h.section.class("panel issue-panel", open && "open").children(
    h.button.class("panel-head").attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
      .on("click", SessionPageMessage.ToggledIssue({ open: !open })).children(
        h.span.class("panel-title").children("Original issue"),
        h.span.class("chevron").attr("aria-hidden", "true").children(open ? "–" : "+")
      ),
    h.div.class("panel-body").children(IssueBody(h, session))
  )
)

const IssueBody = SessionPageDef.fragment((h, session: Session) => [
  session.issue.labels.length > 0 &&
  h.div.class("labels").children(
    session.issue.labels.map((label) => h.span.key(label).class("label-chip").children(label))
  ),
  session.issue.description.trim() === ""
    ? h.p.class("muted").children("No description yet.")
    : Markdown(h, session.issue.description),
  session.issue.comments.length > 0 &&
  h.div.class("comments").children(
    h.p.class("eyebrow").children(`${session.issue.comments.length} comments`),
    session.issue.comments.map((comment, index) =>
      h.div.key(String(index)).class("comment").children(
        h.strong(comment.author),
        comment.at !== undefined &&
          h.span.class("muted small").children(` · ${shortDate(comment.at, session.language)}`),
        Markdown(h, comment.body)
      )
    )
  )
])

const CommentLink = SessionPageDef.fragment((h, comment: CommentSource, language: Language) => {
  const label = comment.at === null ? comment.author : `${comment.author}, ${shortDate(comment.at, language)}`
  return comment.url === null
    ? h.span.children(label)
    : h.a.attrs({ href: comment.url, target: "_blank", rel: "noreferrer" }).children(label)
})

const DecisionsPanel = SessionPageDef.fragment((h, model: Model, session: Session) => {
  const decisions = decisionsOf(session)
  const proposed = decisions.filter((d) => d.status === "proposed").length
  const standing = decisions.filter((d) => d.status === "accepted" && replacementOf(session, d) === undefined).length
  return h.section.class("panel decisions-panel open").children(
    h.div.class("panel-head static").children(
      h.span.class("panel-title").children("Decisions"),
      h.span.class("muted small").children(proposed > 0 ? `${proposed} to confirm` : `${standing} decided`)
    ),
    decisions.length === 0
      ? h.p.class("muted small panel-body").children(
        "What you decide, and what earlier comments already settled, collects here while Claude grills you."
      )
      : h.ol.class("decision-list panel-body").children(decisions.map((d) => DecisionItem(h, model, session, d))),
    proposed > 0 &&
      h.p.class("muted small panel-body").children("Points from comments are only published once you confirm them.")
  )
})

const DecisionItem = SessionPageDef.fragment((h, model: Model, session: Session, decision: Decision) => {
  const replacement = replacementOf(session, decision)
  const editing = model.editingDecision?.id === decision.id ? model.editingDecision : null
  const question = decision.questionId === null
    ? undefined
    : session.questions.find((q) => q.id === decision.questionId)
  const setStatus = (status: DecisionStatus, label: string) =>
    h.button.class("link small").attr("type", "button")
      .on("click", SessionPageMessage.ClickedDecisionStatus({ decisionId: decision.id, status })).children(label)
  const edit = h.button.class("link small").attr("type", "button")
    .on("click", SessionPageMessage.ClickedEditDecision({ decisionId: decision.id, text: decision.text })).children(
      "Edit"
    )
  return h.li.key(decision.id).class("decision", replacement ? "replaced" : decision.status).children(
    editing !== null
      ? h.form.class("note-composer").on("submit", SessionPageMessage.SubmittedDecision()).children(
        h.textarea.attrs({ rows: "2", "aria-label": "Decision" }).value(editing.text)
          .on("input", ({ value }) => SessionPageMessage.UpdatedDecisionText({ text: value }))
          .on(
            "keydown",
            ({ ctrl, key, meta }) =>
              (ctrl || meta) && key === "Enter" ? SessionPageMessage.SubmittedDecision() : undefined,
            {
              preventDefault: true
            }
          ),
        h.div.class("note-actions").children(
          h.button.class("button small").attr("type", "button").on("click", SessionPageMessage.ClickedCancelDecision())
            .children("Cancel"),
          h.button.class("button small primary").attr("type", "submit").disabled(editing.text.trim() === "").children(
            "Save"
          )
        )
      )
      : h.p.class("decision-text").children(decision.text),
    h.div.class("decision-meta").children(
      decision.fromComment !== null
        ? h.span.children("From ", CommentLink(h, decision.fromComment, session.language))
        : question !== undefined
        ? h.span.attr("title", question.text).children("From an answer")
        : h.span.children("Decided in the room"),
      decision.status === "proposed" && h.span.class("pill pill-mid").children("Proposed"),
      decision.status === "rejected" && h.span.class("pill").children("Rejected"),
      replacement !== undefined && h.span.class("pill").children("Replaced")
    ),
    decision.differsFrom !== null &&
      h.p.class("decision-differs").children(
        "Differs from ",
        CommentLink(h, decision.differsFrom.comment, session.language),
        decision.differsFrom.note === "" ? "" : `: ${decision.differsFrom.note}`
      ),
    editing === null &&
      h.div.class("decision-actions").children(
        decision.status === "proposed" && [setStatus("accepted", "Confirm"), setStatus("rejected", "Reject"), edit],
        decision.status === "accepted" && replacement === undefined && [edit, setStatus("rejected", "Remove")],
        decision.status === "rejected" && setStatus("accepted", "Restore")
      )
  )
})

const TranscriptPanel = SessionPageDef.fragment((h, session: Session) =>
  h.section.class("panel transcript-panel open").children(
    h.div.class("panel-head static").children(
      h.span.class("panel-title").children("Transcript"),
      h.span.class("muted small").children(
        `${session.transcript.length} ${session.transcript.length === 1 ? "fragment" : "fragments"}`
      )
    ),
    session.transcript.length === 0
      ? h.p.class("muted small panel-body").children(
        `Everything you say shows up here, as ${transcriberName(engineOf(h) ?? "hex")} transcribes it.`
      )
      : h.ol.class("timeline panel-body").children(
        [...session.transcript].reverse().map((segment) => TranscriptItem(h, session, segment))
      )
  )
)

const TranscriptItem = SessionPageDef.fragment((h, session: Session, segment: Segment) => {
  const question = segment.questionId ? session.questions.find((q) => q.id === segment.questionId) : undefined
  return h.li.key(segment.id).class("timeline-item", segment.kind).children(
    h.div.class("timeline-meta").children(
      h.span.class("kind").children(
        segment.kind === "answer" ? "Answer" : segment.kind === "revision" ? "Change to the ticket" : "Discussion"
      ),
      h.span.class("muted").children(
        relativeTime(segment.at),
        segment.durationMs > 0 ? ` · ${duration(segment.durationMs)}` : ""
      )
    ),
    question && h.p.class("timeline-question").children(question.text),
    SegmentText(h, segment, "timeline-text")
  )
})

const SegmentText = SessionPageDef.fragment((
  h,
  segment: Segment,
  className: string,
  turns: ReadonlyArray<Turn> = turnsOf(segment)
) =>
  segment.speakers === undefined
    ? h.p.class(className).children(turns.map((turn) => turn.text).join("\n\n"))
    : h.div.class(className, "turns").children(
      turns.map((turn, index) =>
        h.p.key(String(index)).class("turn").children(
          turn.speaker !== null && h.strong.class("speaker").children(turn.speaker),
          turn.text
        )
      )
    )
)

const captureCopy = (capture: Capture): readonly [title: string, hint: string] => {
  switch (capture.stage) {
    case "starting":
      return ["Starting Biscotti…", "Waiting for its recording to show up."]
    case "recording":
      return [
        "Recording in Biscotti",
        capture.detail || "Stop it there when you're done. The transcript arrives here by itself."
      ]
    case "transcribing":
      return [
        "Biscotti is transcribing…",
        "The transcript is imported as soon as it's ready. If Biscotti shows an error, retry it there."
      ]
    case "missing":
      return ["Biscotti didn't start recording", capture.detail]
    case "unreachable":
      return ["Can't reach Biscotti", capture.detail]
  }
}

const CaptureStatus = SessionPageDef.fragment((h, model: Model, capture: Capture, compact: boolean) => {
  const [title, hint] = captureCopy(capture)
  const stuck = capture.stage === "missing" || capture.stage === "unreachable"
  return h.div.class("recorder capture", compact && "compact", capture.stage).attr("aria-live", "polite").children(
    capture.stage === "recording"
      ? h.span.class("record-button elsewhere").children(h.span.class("rec-dot"))
      : stuck
      ? h.span.class("record-button warning").attr("aria-hidden", "true").children("!")
      : h.span.class("record-button working").children(h.span.class("spinner light")),
    h.div.class("recorder-text").children(
      h.strong(title),
      h.span.class("capture-hint").children(hint),
      h.div.class("recorder-row").children(
        capture.stage === "recording" &&
          h.span.class("timer").children(
            duration(Math.max(0, model.now - new Date(capture.startedAt).getTime()))
          ),
        h.button.class("link capture-cancel").attr("type", "button").on(
          "click",
          SessionPageMessage.ClickedCancelCapture()
        )
          .children(stuck ? "Stop waiting" : "Don't import")
      )
    )
  )
})

const Waveform = SessionPageDef.fragment((h, levels: ReadonlyArray<number>) => {
  const padded = [...Array.from({ length: Math.max(0, BARS - levels.length) }, () => 0), ...levels.slice(-BARS)]
  return h.div.class("waveform").attr("aria-hidden", "true").children(
    padded.map((level, index) =>
      h.span.key(String(index)).attr("style", `--level: ${Math.max(0.06, level).toFixed(3)}`)
    )
  )
})

const Recorder_ = SessionPageDef.fragment((
  h,
  model: Model,
  session: Session,
  target: string,
  label: string,
  compact: boolean,
  hint?: ReturnType<typeof TalkHint>
) => {
  const engine = engineOf(h)
  const capture = session.capture ?? null
  if (capture !== null && captureTargetOf(capture) === target) return CaptureStatus(h, model, capture, compact)
  if (model.starting === target) {
    return h.div.class("recorder", compact && "compact", "transcribing").children(
      h.span.class("record-button working").children(h.span.class("spinner light")),
      h.div.class("recorder-text").children(
        h.strong("Opening Biscotti…"),
        h.span.class("muted small").children("It starts recording right away.")
      )
    )
  }
  const recording = model.recording?.target === target ? model.recording : null
  const transcribing = model.transcribing === target
  const otherBusy = (model.recording !== null && recording === null) ||
    (model.transcribing !== null && !transcribing) || engine === null || capture !== null || model.starting !== null
  if (transcribing) {
    return h.div.class("recorder", compact && "compact", "transcribing").children(
      h.span.class("record-button working").children(h.span.class("spinner light")),
      h.div.class("recorder-text").children(
        h.strong("Transcribing with Hex…"),
        h.span.class("muted small").children("Parakeet runs locally on this Mac")
      )
    )
  }
  if (recording) {
    return h.div.class("recorder", compact && "compact", "live").children(
      h.button.class("record-button stop").attrs({ type: "button", "aria-label": "Stop recording" })
        .disabled(!recording.live)
        .on("click", SessionPageMessage.ClickedStopRecording()).children(StopIcon(h)),
      h.div.class("recorder-live").children(
        Waveform(h, model.levels),
        h.div.class("recorder-row").children(
          h.span.class("rec-dot"),
          h.span.class("timer").children(recording.live ? duration(model.elapsedMs) : "Asking for the microphone…"),
          h.button.class("link").attr("type", "button").on("click", SessionPageMessage.ClickedCancelRecording())
            .children(
              "Discard"
            )
        )
      )
    )
  }
  return h.div.class("recorder", compact && "compact").children(
    h.button.class("record-button").attrs({ type: "button", "aria-label": label }).disabled(otherBusy)
      .on("click", SessionPageMessage.ClickedRecord({ target })).children(MicIcon(h)),
    h.div.class("recorder-text").children(
      h.strong(label),
      hint ?? (!compact && h.span.class("muted small").children(
        engine !== null && recordsByItself(engine)
          ? "Press the button or the space bar: Biscotti records, and labels who said what."
          : "Press the button or the space bar, then just talk."
      ))
    )
  )
})

const NoteComposer = SessionPageDef.fragment((
  h,
  model: Model,
  target: string,
  placeholder: string,
  submit: string = "Add",
  primary: boolean = true
) =>
  model.composing === target
    ? h.form.class("note-composer").on("submit", SessionPageMessage.SubmittedNote()).children(
      h.textarea.attrs({ rows: "3", placeholder, "aria-label": placeholder }).value(model.note)
        .on("input", ({ value }) => SessionPageMessage.UpdatedNote({ text: value }))
        .on(
          "keydown",
          ({ ctrl, key, meta }) => (ctrl || meta) && key === "Enter" ? SessionPageMessage.SubmittedNote() : undefined,
          {
            preventDefault: true
          }
        ),
      h.div.class("note-actions").children(
        h.button.class("button small").attr("type", "button").on("click", SessionPageMessage.ClickedCancelNote())
          .children("Cancel"),
        h.button.class("button small", primary && "primary").attr("type", "submit").disabled(model.note.trim() === "")
          .children(submit)
      )
    )
    : null
)

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })

const shortened = (text: string, room: number) => {
  const cut = text.slice(0, room)
  const space = cut.lastIndexOf(" ")
  return `${(space > room / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

const previewOf = (segment: Segment): ReadonlyArray<Turn> | null => {
  const turns = turnsOf(segment)
  if (turns.reduce((total, turn) => total + turn.text.length, 0) <= PREVIEW_CHARS) return null
  const kept: Array<Turn> = []
  let room = PREVIEW_CHARS
  for (const turn of turns) {
    if (turn.text.length > room) {
      if (room >= 40 || kept.length === 0) kept.push({ speaker: turn.speaker, text: shortened(turn.text, room) })
      else kept[kept.length - 1] = { ...kept[kept.length - 1]!, text: `${kept[kept.length - 1]!.text}…` }
      return kept
    }
    kept.push(turn)
    room -= turn.text.length
  }
  return kept
}

const DiscussionStage = SessionPageDef.fragment((h, model: Model, session: Session, inlineError: string | null) => {
  const fragments = [...discussionOf(session)].reverse()
  return h.section.class("card stage").children(
    h.div.class("stage-intro").children(
      h.p.class("eyebrow").children("Open discussion"),
      h.h2.class("stage-title").children(
        fragments.length > 0
          ? "Anything else to add?"
          : "Start by talking about the ticket."
      ),
      h.p.class("muted").children(
        "What is it for, who asked for it, what do you already know? Then let Claude grill you."
      )
    ),
    Recorder_(h, model, session, DISCUSSION, "Record discussion", false),
    inlineError !== null && RecorderAlert(h, inlineError),
    model.composing === DISCUSSION
      ? NoteComposer(h, model, DISCUSSION, "Type what was said…")
      : h.button.class("link small").attr("type", "button").on(
        "click",
        SessionPageMessage.ClickedType({ target: DISCUSSION })
      )
        .children("or type a note"),
    DiscussionFragments(h, model, session, fragments, true)
  )
})

const DiscussionFragments = SessionPageDef.fragment((
  h,
  model: Model,
  session: Session,
  fragments: ReadonlyArray<Segment>,
  limited: boolean
) => {
  const fresh = freshIdsOf(model, session)
  const shown = model.allFragments || !limited ? fragments : fragments.slice(0, SHOWN_FRAGMENTS)
  return h.div.class("fragments").children(
    fragments.length === 0
      ? h.p.class("fragments-empty muted small").children(
        `Everything you say shows up here, as ${transcriberName(engineOf(h) ?? "hex")} transcribes it.`
      )
      : [
        h.div.class("fragments-head").children(
          h.h3.class("fragments-title").children("Recorded so far"),
          h.span.class("muted small").children(
            `${fragments.length} ${fragments.length === 1 ? "fragment" : "fragments"}`
          )
        ),
        h.ol.class("fragment-list").children(
          shown.map((segment) => FragmentItem(h, model, segment, fresh.includes(segment.id)))
        ),
        limited && fragments.length > SHOWN_FRAGMENTS &&
        h.button.class("link small fragments-more").attrs({
          type: "button",
          "aria-expanded": model.allFragments ? "true" : "false"
        })
          .on("click", SessionPageMessage.ToggledAllFragments()).children(
            model.allFragments ? "Show only the latest" : `Show all ${fragments.length}`
          )
      ]
  )
})

const FragmentItem = SessionPageDef.fragment((h, model: Model, segment: Segment, fresh: boolean) => {
  const preview = previewOf(segment)
  const expanded = model.expandedFragments.includes(segment.id)
  const typed = segment.durationMs === 0 && segment.speakers === undefined && segment.captureId === undefined
  return h.li.key(segment.id).class("fragment", fresh && "fresh").children(
    h.div.class("fragment-meta").children(
      h.time.attrs({ datetime: segment.at, title: new Date(segment.at).toLocaleString() }).children(
        clockTime(segment.at)
      ),
      segment.durationMs > 0 && h.span.children(duration(segment.durationMs)),
      typed && h.span.children("Typed"),
      fresh && h.span.class("pill pill-ok fragment-badge").children("Just added")
    ),
    preview !== null && !expanded
      ? SegmentText(h, segment, "fragment-text", preview)
      : SegmentText(h, segment, "fragment-text"),
    preview !== null &&
      h.button.class("link small").attrs({ type: "button", "aria-expanded": expanded ? "true" : "false" })
        .on("click", SessionPageMessage.ToggledFragment({ segmentId: segment.id })).children(
          expanded ? "Show less" : "Show more"
        )
  )
})

const GrillPrompt = SessionPageDef.fragment((h, session: Session, openCount: number, recording: boolean) => {
  const started = session.questions.length > 0
  if (started && openCount > 0) return null
  return h.div.class("card grill-prompt").children(
    h.div.children(
      h.strong(started ? "All questions handled." : "Ready when you are."),
      h.p.class("muted small").children(
        started
          ? "Ask for another round, or write the refined ticket below."
          : "Claude reads the issue and what you said, explores the code, and asks what's unclear."
      )
    ),
    h.button.class("button", session.draft === null && "primary").attr("type", "button").disabled(recording)
      .on("click", SessionPageMessage.ClickedGrill()).children(
        SparkIcon(h),
        started ? "Another round" : "Grill us"
      )
  )
})

const editorLink = (session: Session, path: string, line: number | null) =>
  `vscode://file${session.repoPath.replace(/\/$/, "")}/${path}${line !== null ? `:${line}` : ""}`

const currentQuestion = (session: Session) => {
  const rounds = [...new Set(session.questions.map((q) => q.round))].sort((a, b) => b - a)
  return rounds.flatMap((round) => session.questions.filter((q) => q.round === round))
    .find((q) => q.status === "open")
}

const answersOf = (session: Session, questionId: string) =>
  session.transcript.filter((s) => s.questionId === questionId)

const answeringBusy = (model: Model, session: Session, questionId: string) =>
  model.recording?.target === questionId || model.transcribing === questionId || model.starting === questionId ||
  session.capture?.questionId === questionId

const QuestionCard = SessionPageDef.fragment(
  (h, model: Model, session: Session, question: Question, number: number) => {
    const answers = answersOf(session, question.id)
    const recording = answeringBusy(model, session, question.id)
    return h.article.key(question.id).class("card question", question.status, recording && "recording").children(
      h.div.class("question-number").children(String(number)),
      h.div.class("question-body").children(
        h.p.class("question-text").children(Inline(h, question.text)),
        h.p.class("question-why").children(Inline(h, question.why)),
        question.codeRefs.length > 0 &&
          h.ul.class("code-refs").children(
            question.codeRefs.map((ref, index) =>
              h.li.key(String(index)).children(
                h.a.class("code-ref").attrs({ href: editorLink(session, ref.path, ref.line), title: ref.note })
                  .children(h.code(codeLocation(ref))),
                h.span.class("code-note").children(ref.note)
              )
            )
          ),
        answers.length > 0 &&
          h.div.class("answers").children(
            answers.map((answer) => h.blockquote.key(answer.id).children(SegmentText(h, answer, "answer-text")))
          ),
        question.status === "skipped"
          ? h.p.class("muted small").children("Skipped")
          : h.div.class("question-actions").children(
            Recorder_(
              h,
              model,
              session,
              question.id,
              answers.length > 0 ? "Add to the answer" : "Answer out loud",
              true
            ),
            model.composing === question.id
              ? NoteComposer(h, model, question.id, "Type the answer…")
              : !recording &&
                h.div.class("question-links").children(
                  h.button.class("link small").attr("type", "button").on(
                    "click",
                    SessionPageMessage.ClickedType({ target: question.id })
                  )
                    .children("Type instead"),
                  question.status === "open" &&
                    h.button.class("link small").attr("type", "button").on(
                      "click",
                      SessionPageMessage.ClickedSkip({ questionId: question.id })
                    )
                      .children("Skip")
                )
          )
      )
    )
  }
)

const codeLocation = (ref: CodeRef) => `${ref.path}${ref.line !== null ? `:${ref.line}` : ""}`

const lastOpen = (session: Session, questionId: string) =>
  session.questions.every((q) => q.id === questionId || q.status !== "open")

const QuestionScreen = SessionPageDef.fragment((h, model: Model, session: Session, question: Question) => {
  const inRound = session.questions.filter((q) => q.round === question.round)
  const answers = answersOf(session, question.id)
  const busy = answeringBusy(model, session, question.id)
  const composing = model.composing === question.id
  const explanation = question.explanation ?? null
  const fresh = answers.length === 0 && !busy && !composing
  const clear = clearCount(session)
  const total = checklistOf(session).length
  const step = `${inRound.indexOf(question) + 1} / ${inRound.length}`
  return h.div.class("asking-page").children(
    h.div.class("talk-crumbs asking-top").children(
      h.span.children(BackLink(h, session), " · ", IssueLink(h, session, `#${session.issue.iid}`)),
      h.div.class("asking-progress", model.revealed === "progress" && "revealed").children(
        h.button.class("link asking-wrap").attr("type", "button").disabled(busy)
          .on("click", SessionPageMessage.ClickedWrapUp()).children("Wrap up"),
        h.button.class("asking-ring").attrs({
          type: "button",
          title: `${clear} of ${total} clear`,
          "aria-label": `${clear} of ${total} clear`,
          "aria-expanded": model.revealed === "progress" ? "true" : "false"
        }).on("click", SessionPageMessage.ToggledReveal({ area: "progress" })).children(
          Readiness(h, clear, total, "small")
        )
      )
    ),
    h.div.class("asking-stage").children(
      h.article.key(question.id).class("asking-question", explanation === null ? "no-explanation" : "with-explanation")
        .children(
          h.div.class("asking-main").children(
            h.div.class("asking-head").children(
              fresh
                ? h.span.class("asking-count", model.revealed === "counter" && "revealed").children(
                  h.button.class("asking-step").attrs({
                    type: "button",
                    "aria-label": `Question ${step}`,
                    "aria-expanded": model.revealed === "counter" ? "true" : "false"
                  }).on("click", SessionPageMessage.ToggledReveal({ area: "counter" })).children(step),
                  h.span.class("asking-aside").children(
                    h.button.class("link").attr("type", "button")
                      .on("click", SessionPageMessage.ClickedType({ target: question.id })).children("Type instead"),
                    h.button.class("link").attr("type", "button")
                      .on("click", SessionPageMessage.ClickedSkip({ questionId: question.id })).children("Skip")
                  )
                )
                : h.span.class("asking-count").children(h.span.class("asking-step").children(step))
            ),
            h.h1.class("asking-text").children(Inline(h, question.text)),
            question.why.trim() !== "" && h.p.class("asking-why").children(Inline(h, question.why)),
            question.codeRefs.length > 0 && CodePlaces(h, session, question, model.codeOpen),
            h.div.class("asking-answer").children(
              answers.map((answer) => AnswerPart(h, model, answer, busy)),
              AnswerControls(h, model, session, question, answers.length > 0, busy, composing)
            )
          ),
          explanation !== null &&
            h.aside.class("explanation").children(
              h.iframe.attrs({
                title: "Explanation",
                "data-explanation": "",
                sandbox: "allow-scripts",
                srcdoc: explanationDocument(explanation, session.language)
              })
            )
        )
    )
  )
})

const CodePlaces = SessionPageDef.fragment((h, session: Session, question: Question, open: boolean) => [
  h.button.class("code-toggle").attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
    .on("click", SessionPageMessage.ToggledCode()).children(
      `${plural(question.codeRefs.length, "place", "places")} in the code`,
      h.span.class("chevron").attr("aria-hidden", "true").children(open ? "▾" : "›")
    ),
  open &&
  h.div.class("snippets").children(
    question.codeRefs.map((ref, index) =>
      h.figure.key(String(index)).class("snippet").children(
        h.figcaption.children(
          h.span.children(ref.note),
          h.a.class("snippet-link").attr("href", editorLink(session, ref.path, ref.line)).children(
            `${codeLocation(ref)} ↗`
          )
        ),
        ref.snippet !== undefined &&
          h.pre.children(
            ref.snippet.lines.map((line, at) =>
              h.span.key(String(at)).class("snippet-line").children(
                h.span.class("line-number").attr("aria-hidden", "true").children(String(ref.snippet!.start + at)),
                line
              )
            )
          )
      )
    )
  )
])

const FocusAtEnd = Mount.make("FocusAtEnd", {}, (node: HTMLTextAreaElement | HTMLInputElement) =>
  Effect.sync(() => {
    node.focus()
    node.setSelectionRange(node.value.length, node.value.length)
  }).pipe(Effect.as(Component.noop)))

const AnswerPart = SessionPageDef.fragment((h, model: Model, answer: Segment, busy: boolean) => {
  const editing = model.editingSegment?.id === answer.id ? model.editingSegment : null
  if (editing !== null) {
    return h.form.key(answer.id).class("answer-edit").on("submit", SessionPageMessage.SubmittedSegment()).children(
      h.textarea.attrs({ rows: "3", "aria-label": "Correct this part of the answer" }).value(editing.text)
        .onMount(FocusAtEnd())
        .on("input", ({ value }) => SessionPageMessage.UpdatedSegmentText({ text: value }))
        .on(
          "keydown",
          ({ ctrl, key, meta }) =>
            (ctrl || meta) && key === "Enter"
              ? SessionPageMessage.SubmittedSegment()
              : key === "Escape"
              ? SessionPageMessage.ClickedCancelSegment()
              : undefined,
          { preventDefault: true }
        ),
      h.div.class("answer-edit-actions").children(
        h.button.class("link").attr("type", "button").on("click", SessionPageMessage.ClickedCancelSegment())
          .children("Cancel"),
        h.button.class("button small").attr("type", "submit").disabled(editing.text.trim() === "").children("Save")
      )
    )
  }
  const edit = SessionPageMessage.ClickedEditSegment({ segmentId: answer.id, text: answer.text })
  return h.div.key(answer.id).class("answer-part", !busy && "editable").on("click", edit).children(
    SegmentText(h, answer, "answer-text"),
    !busy &&
      h.button.class("answer-pen").attrs({ type: "button", "aria-label": "Correct this part of the answer" })
        .on("click", edit).children("✎")
  )
})

const AnswerControls = SessionPageDef.fragment((
  h,
  model: Model,
  session: Session,
  question: Question,
  answered: boolean,
  busy: boolean,
  composing: boolean
) => {
  if (busy) return Recorder_(h, model, session, question.id, "Keep talking", true)
  if (composing) return NoteComposer(h, model, question.id, "Type the answer…")
  const engineReady = engineOf(h) !== null && model.recording === null && model.transcribing === null &&
    model.starting === null && !session.capture
  if (!answered) {
    return h.div.class("asking-record").children(
      h.button.class("record-button").attrs({ type: "button", "aria-label": "Answer out loud" })
        .disabled(!engineReady).on("click", SessionPageMessage.ClickedRecord({ target: question.id }))
        .children(MicIcon(h)),
      h.kbd.class("key").children("space")
    )
  }
  return [
    h.div.class("asking-next").children(
      h.button.class("record-button quiet").attrs({ type: "button", "aria-label": "Keep talking" })
        .disabled(!engineReady).on("click", SessionPageMessage.ClickedRecord({ target: question.id }))
        .children(MicIcon(h)),
      h.button.class("button primary").attr("type", "button").disabled(model.finishing !== null)
        .on("click", SessionPageMessage.ClickedNext({ questionId: question.id })).children(
          lastOpen(session, question.id) ? "Done with this round →" : "Next question →"
        )
    ),
    h.p.class("asking-hint").children("Not finished? Press ", h.kbd.class("key").children("space"), " to continue")
  ]
})

const DraftPrompt = SessionPageDef.fragment((h, session: Session, busy: boolean) =>
  h.section.class("draft").children(
    h.div.class("section-head").children(
      h.h2.class("section-title").children("Refined ticket")
    ),
    h.div.class("card grill-prompt").children(
      h.div.children(
        h.strong("Turn the conversation into a ticket."),
        h.p.class("muted small").children(
          `Written in ${
            session.language === "nl" ? "Dutch" : "English"
          }, with scope, acceptance criteria and technical notes.`
        )
      ),
      h.button.class("button").attr("type", "button").disabled(session.transcript.length === 0 || busy)
        .on("click", SessionPageMessage.ClickedDraft()).children("Write the ticket")
    )
  )
)

interface TicketSection {
  readonly heading: string | null
  readonly raw: string
  readonly body: string
}

const sectionsOf = (description: string): ReadonlyArray<TicketSection> => {
  const chunks: Array<{ heading: string | null; lines: Array<string> }> = []
  let inCode = false
  for (const line of description.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*```/.test(line)) inCode = !inCode
    const heading = inCode ? null : line.match(/^##\s+(.+?)\s*#*\s*$/)
    const last = chunks.at(-1)
    if (heading) chunks.push({ heading: heading[1]!, lines: [line] })
    else if (last === undefined) chunks.push({ heading: null, lines: [line] })
    else last.lines.push(line)
  }
  return chunks
    .map((c) => ({
      heading: c.heading,
      raw: c.lines.join("\n"),
      body: (c.heading === null ? c.lines : c.lines.slice(1)).join("\n").trim()
    }))
    .filter((section) => section.heading !== null || section.body !== "")
}

const withSection = (description: string, index: number, body: string) =>
  sectionsOf(description).map((section, at) => {
    if (at !== index) return section.raw
    const [first = "", ...rest] = section.raw.split("\n")
    const head = section.heading === null ? "" : `${first}\n`
    const trailing = (section.heading === null ? section.raw : rest.join("\n")).match(/\n*$/)?.[0] ?? ""
    return `${head}${body.trim()}${trailing}`
  }).join("\n")

const TITLE = "title"
const sectionKey = (section: TicketSection) => `section:${section.heading ?? ""}`

const changedParts = (before: Draft, after: Draft) => {
  const old = new Map(sectionsOf(before.description).map((section) => [sectionKey(section), section.body]))
  return [
    ...(before.title.trim() === after.title.trim() ? [] : [TITLE]),
    ...sectionsOf(after.description).filter((section) => old.get(sectionKey(section)) !== section.body).map(
      sectionKey
    )
  ]
}

const ticketLocked = (model: Model, session: Session) => isBusy(session.agent) || recordingBusy(model, session)

const TicketScreen = SessionPageDef.fragment((
  h,
  model: Model,
  session: Session,
  draft: Draft,
  inlineError: string | null
) => {
  const locked = ticketLocked(model, session)
  return h.div.class("ticket-grid").children(
    h.article.class("ticket").children(
      h.div.class("talk-crumbs").children(
        h.span.children(BackLink(h, session), " · ", IssueLink(h, session, `#${session.issue.iid}`))
      ),
      h.p.class("ticket-eyebrow").children("The refined ticket"),
      TicketTitle(h, model, draft, locked),
      sectionsOf(draft.description).map((section, index) => TicketPart(h, model, section, index, locked))
    ),
    TicketSide(h, model, session, inlineError)
  )
})

const sectionKeys =
  (submit: ReturnType<typeof SessionPageMessage.SubmittedSection>) =>
  ({ ctrl, key, meta }: { ctrl: boolean; key: string; meta: boolean }) =>
    (ctrl || meta) && key === "Enter"
      ? submit
      : key === "Escape"
      ? SessionPageMessage.ClickedCancelSection()
      : undefined

const SectionActions = SessionPageDef.fragment((h, saveable: boolean) =>
  h.div.class("ticket-edit-actions").children(
    h.button.class("link").attr("type", "button").on("click", SessionPageMessage.ClickedCancelSection())
      .children("Cancel"),
    h.button.class("button small").attr("type", "submit").disabled(!saveable).children("Save")
  )
)

const TicketTitle = SessionPageDef.fragment((h, model: Model, draft: Draft, locked: boolean) => {
  const editing = model.editingSection !== null && model.editingSection.section === null ? model.editingSection : null
  if (editing !== null) {
    return h.form.class("ticket-title-edit").on("submit", SessionPageMessage.SubmittedSection()).children(
      h.input.class("ticket-title-input").attrs({ type: "text", "aria-label": "Title" }).value(editing.text)
        .onMount(FocusAtEnd())
        .on("input", ({ value }) => SessionPageMessage.UpdatedSectionText({ text: value }))
        .on("keydown", sectionKeys(SessionPageMessage.SubmittedSection()), { preventDefault: true }),
      SectionActions(h, editing.text.trim() !== "")
    )
  }
  const edit = SessionPageMessage.ClickedEditSection({ section: null })
  return h.div.class("ticket-heading", !locked && "editable", model.changed.includes(TITLE) && "changed")
    .on("click", () => (locked ? undefined : edit)).children(
      h.h1.class("ticket-title").children(draft.title),
      !locked &&
        h.button.class("ticket-pen").attrs({ type: "button", "aria-label": "Edit the title" }).on("click", edit)
          .children("✎")
    )
})

const TicketPart = SessionPageDef.fragment((
  h,
  model: Model,
  section: TicketSection,
  index: number,
  locked: boolean
) => {
  const key = `${index}:${section.heading ?? ""}`
  const editing = model.editingSection?.section === index ? model.editingSection : null
  const heading = section.heading !== null && h.h2.class("ticket-section-title").children(Inline(h, section.heading))
  if (editing !== null) {
    return h.form.key(key).class("ticket-section", "editing").on("submit", SessionPageMessage.SubmittedSection())
      .children(
        heading,
        h.textarea.attrs({
          rows: String(Math.min(18, Math.max(4, editing.text.split("\n").length + 1))),
          "aria-label": section.heading === null ? "Introduction" : `Edit ${section.heading}`,
          spellcheck: "true"
        }).value(editing.text)
          .onMount(FocusAtEnd())
          .on("input", ({ value }) => SessionPageMessage.UpdatedSectionText({ text: value }))
          .on("keydown", sectionKeys(SessionPageMessage.SubmittedSection()), { preventDefault: true }),
        SectionActions(h, true)
      )
  }
  const edit = SessionPageMessage.ClickedEditSection({ section: index })
  return h.section.key(key).class(
    "ticket-section",
    !locked && "editable",
    model.changed.includes(sectionKey(section)) && "changed"
  ).on("click", () => (locked ? undefined : edit)).children(
    heading,
    section.body === "" ? h.p.class("muted").children("Empty.") : Markdown(h, section.body),
    !locked &&
      h.button.class("ticket-pen").attrs({
        type: "button",
        "aria-label": section.heading === null ? "Edit the introduction" : `Edit ${section.heading}`
      }).on("click", edit).children("✎")
  )
})

const TicketSide = SessionPageDef.fragment((h, model: Model, session: Session, inlineError: string | null) => {
  const provider = providerName(session.issue.provider)
  const labels = AsyncResult.isSuccess(h.queries.config)
    ? h.queries.config.value.labels
    : { toRefine: "ready-for-refinement", refined: "ready-for-development" }
  const locked = ticketLocked(model, session)
  const proposed = decisionsOf(session).filter((d) => d.status === "proposed")
  const changes = draftDecisionChanges(session)
  const one = proposed.length === 1
  return h.aside.class("ticket-side").attr("aria-label", "Publish the ticket").children(
    h.ul.class("ticket-what").children(
      h.li("Replaces the issue's title and description"),
      h.li("Adds the decisions and the full transcript as a comment"),
      h.li(`Moves it from ${labels.toRefine} to ${labels.refined}`)
    ),
    (changes > 0 || proposed.length > 0) &&
      h.div.class("ticket-notes").children(
        changes > 0 &&
          h.p.class("ticket-note").children(
            "Decisions changed since this ticket was written. ",
            h.button.class("link").attr("type", "button").disabled(locked)
              .on("click", SessionPageMessage.ClickedUpdateForDecisions()).children("Ask Claude to update it")
          ),
        proposed.length > 0 &&
          h.p.class("ticket-note").children(
            `${proposed.length} ${one ? "proposal" : "proposals"} from comments ${
              one ? "stays" : "stay"
            } out of the comment until you confirm ${one ? "it" : "them"}. `,
            h.button.class("link").attrs({
              type: "button",
              "aria-expanded": model.proposalsOpen ? "true" : "false",
              "aria-controls": "ticket-proposals"
            }).on("click", SessionPageMessage.ToggledProposals()).children(model.proposalsOpen ? "Hide" : "Review")
          ),
        proposed.length > 0 && model.proposalsOpen &&
          h.ol.class("decision-list ticket-proposals").attr("id", "ticket-proposals").children(
            proposed.map((d) => DecisionItem(h, model, session, d))
          )
      ),
    h.button.class("button primary large ticket-publish").attr("type", "button")
      .disabled(locked || model.editingSection !== null || h.isRunning(RunAction))
      .on("click", SessionPageMessage.ClickedPublish()).children(`Publish to ${provider}`),
    TicketChange(h, model, session, inlineError)
  )
})

const TicketChange = SessionPageDef.fragment((h, model: Model, session: Session, inlineError: string | null) => {
  if (session.agent.status === "revising") {
    const asked = session.transcript.findLast((s) => s.kind === "revision")
    return h.div.class("ticket-change", "revising").attr("aria-live", "polite").children(
      h.strong("Claude is revising the ticket"),
      asked !== undefined && h.blockquote.class("ticket-asked").children(SegmentText(h, asked, "ticket-asked-text")),
      h.div.class("ticket-change-row").children(
        h.span.class("ticket-spinner").attr("aria-hidden", "true"),
        h.span.class("ticket-change-status").children(
          session.agent.activity.at(-1) ?? "Only what you asked for changes"
        )
      )
    )
  }
  const capture = session.capture ?? null
  const busy = model.recording?.target === TICKET || model.transcribing === TICKET || model.starting === TICKET ||
    (capture !== null && captureTargetOf(capture) === TICKET)
  const ready = engineOf(h) !== null && !recordingBusy(model, session) && model.editingSection === null
  return h.div.class("ticket-change").children(
    h.strong("Tell Claude what to change"),
    inlineError !== null && RecorderAlert(h, inlineError),
    busy
      ? Recorder_(h, model, session, TICKET, "Tell Claude what to change", true)
      : model.composing === TICKET
      ? NoteComposer(h, model, TICKET, "For example: the session list is a follow-up", "Send", false)
      : [
        h.p.class("ticket-change-hint").children(
          "Say what's off, and Claude revises only that part. Or click a section to edit it yourself."
        ),
        h.div.class("ticket-change-row").children(
          h.button.class("record-button quiet").attrs({ type: "button", "aria-label": "Tell Claude what to change" })
            .disabled(!ready).on("click", SessionPageMessage.ClickedRecord({ target: TICKET })).children(MicIcon(h)),
          h.kbd.class("key").children("space"),
          h.button.class("link").attr("type", "button").disabled(model.editingSection !== null)
            .on("click", SessionPageMessage.ClickedType({ target: TICKET })).children("type instead")
        )
      ]
  )
})

const TicketDone = SessionPageDef.fragment((h, session: Session) => {
  const provider = providerName(session.issue.provider)
  return h.div.class("ticket-done").children(
    h.span.class("ticket-done-check").attr("aria-hidden", "true").children("✓"),
    h.h1.class("ticket-done-title").children(`#${session.issue.iid} is refined`),
    h.p.class("ticket-done-sub").children(
      `Published to ${provider}, with the decisions and transcript as a comment.`
    ),
    h.a.class("button primary large").attr("href", AppRoute.Repo.href({ params: { "*": session.issue.projectPath } }))
      .children("Next ticket →"),
    h.a.class("link ticket-done-view").attrs({ href: session.issue.webUrl, target: "_blank", rel: "noreferrer" })
      .children(`View on ${provider} ↗`)
  )
})

const CONTROLS =
  "button, a[href], input, textarea, select, summary, iframe, [contenteditable]:not([contenteditable='false']), [role=button], [role=link], [role=radio], [role=checkbox], [role=switch], [role=tab], [role=menuitem], [role=option], [role=textbox]"

const onAControl = (event: KeyboardEvent) => {
  const target = event.composedPath()[0]
  return target instanceof Element &&
    (target.closest(CONTROLS) !== null || (target instanceof HTMLElement && target.isContentEditable))
}

const ListenForKeys = Mount.makeStream(
  "ListenForKeys",
  { args: { enabled: Schema.Boolean } },
  (node: HTMLElement, { enabled }, changes) =>
    Stream.callback<"space" | "enter">((queue) =>
      Effect.gen(function*() {
        let listening = enabled
        yield* changes.pipe(
          Stream.runForEach((args) => Effect.sync(() => (listening = args.enabled))),
          Effect.forkScoped
        )
        const onKey = (event: KeyboardEvent) => {
          const key = event.key === " " ? "space" : event.key === "Enter" ? "enter" : null
          if (
            key === null || !listening || event.repeat || event.defaultPrevented || event.isComposing ||
            event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || onAControl(event)
          ) return
          event.preventDefault()
          Queue.offerUnsafe(queue, key)
        }
        const document = node.ownerDocument
        yield* Effect.acquireRelease(
          Effect.sync(() => document.addEventListener("keydown", onKey)),
          () => Effect.sync(() => document.removeEventListener("keydown", onKey))
        )
      })
    )
)

export const SessionPageNoDeps = SessionPageDef.make({
  init: () => ({
    recording: null,
    levels: [],
    elapsedMs: 0,
    transcribing: null,
    starting: null,
    checking: false,
    checkedAt: 0,
    now: 0,
    composing: null,
    note: "",
    editingSection: null,
    revisingFrom: null,
    changed: [],
    proposalsOpen: false,
    issueOpen: null,
    codeOpen: rememberedCodeOpen(),
    editingSegment: null,
    finishing: null,
    editingDecision: null,
    fresh: [],
    ownCaptures: [],
    sawSession: false,
    grillStarted: false,
    askedGrill: null,
    wrapUp: false,
    talkMore: false,
    revealed: null,
    expandedFragments: [],
    allFragments: false,
    fragmentsOpen: false,
    error: null
  }),
  update: {
    ClickedRecord: ($, { target }) => $.combine(record(target)),
    SucceededStartRecording: ($) =>
      $.evolve({ recording: (r) => (r === null ? null : { target: r.target, live: true }) }),
    FailedStartRecording: ($, { message, target }) => $.evolve({ recording: null, ...failed(message, target) }),
    MeasuredLevel: ($, { elapsedMs, level }) =>
      $.evolve({ levels: (levels) => [...levels, level].slice(-BARS), elapsedMs }),
    ClickedStopRecording: ($) => $.combine(stopRecording),
    ClickedCancelRecording: ($) => $.evolve({ recording: null, levels: [] }).run(CancelRecording.make()),
    SucceededTranscribe: ($, { added }) =>
      $.evolve({ transcribing: null, levels: [], fresh: (marks) => added === null ? marks : marked(marks, added) }),
    FailedTranscribe: ($, { message, target }) =>
      $.evolve({ transcribing: null, levels: [], ...failed(message, target) }),
    SucceededStartCapture: ($, { captureId }) =>
      $.evolve({
        starting: null,
        checking: false,
        checkedAt: 0,
        ownCaptures: (ids) => captureId === null || ids.includes(captureId) ? ids : [...ids, captureId]
      }),
    FailedStartCapture: ($, { message, target }) => $.evolve({ starting: null, ...failed(message, target) }),
    TickedCapture: ($, { now }) => {
      const capture = sessionOf($)?.capture
      return !capture || $.model.checking || now - $.model.checkedAt < CHECK_EVERY_MS
        ? $.evolve({ now })
        : $.evolve({ now, checking: true, checkedAt: now }).run(
          ImportCapture.make({ id: $.props.id, captureId: capture.id, target: captureTargetOf(capture) })
        )
    },
    TickedGrill: ($, { now }) => $.evolve({ now }),
    CheckedCapture: ($) => $.evolve({ checking: false }),
    FailedCapture: ($, { captureId, message, target }) =>
      $.evolve({ checking: false, ...failed(message, target, captureId) }),
    ClickedCancelCapture: ($) => {
      const capture = sessionOf($)?.capture
      if (!capture) return $.model
      const stillRecording = capture.stage === "starting" || capture.stage === "recording"
      return $.evolve({
        error: stillRecording
          ? {
            message: "Biscotti is still recording. Stop it there before you record again.",
            target: captureTargetOf(capture),
            captureId: null
          }
          : null
      }).run(run($.props.id, ApiAction.CancelCapture({ target: captureTargetOf(capture) })))
    },
    ClickedType: ($, { target }) => $.evolve({ composing: target, note: "", fragmentsOpen: false }),
    UpdatedNote: ($, { text }) => $.evolve({ note: text }),
    SubmittedNote: ($) =>
      $.model.composing === null || $.model.note.trim() === ""
        ? $.model
        : $.model.composing === TICKET
        ? $.combine(revise($.model.note))
        : $.evolve({ composing: null, note: "" }).run(
          run($.props.id, ApiAction.AddNote({ text: $.model.note.trim(), questionId: questionIdOf($.model.composing) }))
        ),
    ClickedCancelNote: ($) => $.evolve({ composing: null, note: "" }),
    ClickedGrill: ($) => $.combine(grill("next")),
    ClickedAskOpen: ($) => $.combine(grill("open")),
    ClickedAnotherRound: ($) => $.combine(grill("more")),
    ClickedWrapUp: ($) => {
      const session = sessionOf($)
      if (session === null || recordingBusy($.model, session) || $.model.finishing !== null) return $.model
      return $.evolve({ wrapUp: true, revealed: null, composing: null, editingSegment: null })
    },
    ClickedBackToQuestion: ($) => $.evolve({ wrapUp: false }),
    ClickedAddSomething: ($) => $.evolve({ talkMore: true, error: null }),
    ClickedBackToEnd: ($) => {
      const session = sessionOf($)
      if (session === null || recordingBusy($.model, session)) return $.model
      return $.evolve({ talkMore: false, composing: null })
    },
    ToggledReveal: ($, { area }) => $.evolve({ revealed: $.model.revealed === area ? null : area }),
    ClickedSkip: ($, { questionId }) => $.run(run($.props.id, ApiAction.Skip({ questionId }))),
    ClickedNext: ($, { questionId }) => $.combine(finish(questionId)),
    ToggledCode: ($) =>
      $.evolve({ codeOpen: !$.model.codeOpen }).run(RememberCodeOpen.make({ open: !$.model.codeOpen })),
    ClickedEditSegment: ($, { segmentId, text }) => {
      const session = sessionOf($)
      const questionId = session?.transcript.find((s) => s.id === segmentId)?.questionId ?? null
      if (session === null || questionId === null || answeringBusy($.model, session, questionId)) return $.model
      return $.model.editingSegment?.id === segmentId
        ? $.model
        : $.evolve({ editingSegment: { id: segmentId, text }, composing: null })
    },
    UpdatedSegmentText: ($, { text }) => $.evolve({ editingSegment: (e) => (e === null ? null : { id: e.id, text }) }),
    SubmittedSegment: ($) => {
      const editing = $.model.editingSegment
      if (editing === null || editing.text.trim() === "") return $.model
      return $.evolve({ editingSegment: null }).run(
        run($.props.id, ApiAction.EditSegment({ segmentId: editing.id, text: editing.text.trim() }))
      )
    },
    ClickedCancelSegment: ($) => $.evolve({ editingSegment: null }),
    ToggledLanguage: ($, { language }) => $.run(run($.props.id, ApiAction.ChangeLanguage({ language }))),
    ClickedDraft: ($) => {
      const session = sessionOf($)
      if (session !== null && recordingBusy($.model, session)) return $.model
      return $.evolve({ error: null }).run(run($.props.id, ApiAction.Draft()))
    },
    ClickedEditSection: ($, { section }) => {
      const session = sessionOf($)
      const draft = session?.draft ?? null
      if (session === null || draft === null || ticketLocked($.model, session)) return $.model
      if ($.model.editingSection !== null && $.model.editingSection.section === section) return $.model
      const text = section === null ? draft.title : sectionsOf(draft.description)[section]?.body
      if (text === undefined) return $.model
      return $.evolve({ editingSection: { section, text }, composing: null, error: null })
    },
    UpdatedSectionText: ($, { text }) =>
      $.evolve({ editingSection: (e) => (e === null ? null : { section: e.section, text }) }),
    SubmittedSection: ($) => {
      const editing = $.model.editingSection
      const draft = sessionOf($)?.draft ?? null
      if (editing === null || draft === null) return $.model
      if (editing.section === null && editing.text.trim() === "") return $.model
      const next = editing.section === null
        ? { title: editing.text.trim(), description: draft.description }
        : { title: draft.title, description: withSection(draft.description, editing.section, editing.text) }
      const same = next.title === draft.title && next.description === draft.description
      return same
        ? $.evolve({ editingSection: null })
        : $.evolve({ editingSection: null }).run(run($.props.id, ApiAction.SaveDraft({ draft: next })))
    },
    ClickedCancelSection: ($) => $.evolve({ editingSection: null }),
    ClickedUpdateForDecisions: ($) => $.combine(revise(FOR_DECISIONS)),
    ToggledProposals: ($) => $.evolve({ proposalsOpen: (open) => !open }),
    ExpiredChanged: ($) => $.evolve({ changed: [] }),
    ClickedPublish: ($) => {
      const session = sessionOf($)
      if (
        session === null || session.draft === null || ticketLocked($.model, session) || $.model.editingSection !== null
      ) return $.model
      return $.evolve({ error: null }).run(run($.props.id, ApiAction.Publish()))
    },
    ToggledIssue: ($, { open }) => $.evolve({ issueOpen: open }),
    ClickedDecisionStatus: ($, { decisionId, status }) => {
      const session = sessionOf($)
      const decision = session === null ? undefined : decisionsOf(session).find((d) => d.id === decisionId)
      if (decision === undefined) return $.model
      return $.run(run($.props.id, ApiAction.UpdateDecision({ decisionId, text: decision.text, status })))
    },
    ClickedEditDecision: ($, { decisionId, text }) => $.evolve({ editingDecision: { id: decisionId, text } }),
    UpdatedDecisionText: ($, { text }) =>
      $.evolve({ editingDecision: (e) => (e === null ? null : { id: e.id, text }) }),
    SubmittedDecision: ($) => {
      const editing = $.model.editingDecision
      const session = sessionOf($)
      const decision = editing === null || session === null
        ? undefined
        : decisionsOf(session).find((d) => d.id === editing.id)
      if (editing === null || decision === undefined || editing.text.trim() === "") return $.model
      return $.evolve({ editingDecision: null }).run(
        run(
          $.props.id,
          ApiAction.UpdateDecision({ decisionId: decision.id, text: editing.text.trim(), status: decision.status })
        )
      )
    },
    ClickedCancelDecision: ($) => $.evolve({ editingDecision: null }),
    SucceededRunAction: ($, { added }) =>
      added === null ? $.model : $.evolve({ fresh: (marks) => marked(marks, added) }),
    FailedRunAction: ($, { message, target }) =>
      $.evolve({ ...failed(message, target), askedGrill: null, finishing: null }),
    ClickedDismissError: ($) => $.evolve({ error: null }),
    ToggledFragment: ($, { segmentId }) =>
      $.evolve({
        expandedFragments: (ids) => ids.includes(segmentId) ? ids.filter((id) => id !== segmentId) : [...ids, segmentId]
      }),
    ToggledAllFragments: ($) => $.evolve({ allFragments: (all) => !all }),
    ToggledFragmentsPanel: ($) => $.evolve({ fragmentsOpen: (open) => !open }),
    TimedFresh: ($, { segmentId, until }) =>
      $.evolve({
        fresh: (marks) =>
          marks.map((m) =>
            m.segmentId === segmentId ? { segmentId, until, phase: m.phase === "restored" ? "resumed" : m.phase } : m
          )
      }),
    ExpiredFresh: ($, { segmentId }) => {
      const captureId = sessionOf($)?.transcript.find((s) => s.id === segmentId)?.captureId
      return $.evolve({
        fresh: (marks) => marks.filter((m) => m.segmentId !== segmentId),
        ownCaptures: (ids) => ids.filter((id) => id !== captureId)
      })
    },
    ReceivedSession: ($, { captureId, captured }) => {
      const own = $.model.sawSession || captureId === null || $.model.ownCaptures.includes(captureId)
        ? $.model.ownCaptures
        : [...$.model.ownCaptures, captureId]
      const fresh = captured.filter((c) => own.includes(c.captureId))
        .reduce((marks, c) => marked(marks, c.segmentId), $.model.fresh)
      const session = sessionOf($)
      const asked = $.model.askedGrill
      const finishing = $.model.finishing
      const revising = session?.agent.status === "revising"
      const from = $.model.revisingFrom
      const settledRevision = session !== null && !revising && from !== null
      return $.evolve({
        sawSession: true,
        revisingFrom: revising && from === null ? session.draft : settledRevision ? null : from,
        changed: settledRevision && session.draft !== null && session.agent.status !== "failed"
          ? changedParts(from, session.draft)
          : $.model.changed,
        finishing: finishing !== null && session?.questions.find((q) => q.id === finishing)?.status === "open"
          ? finishing
          : null,
        askedGrill: asked !== null && session !== null && session.agent.status === "idle" &&
            session.questions.length === asked
          ? asked
          : null,
        wrapUp: $.model.wrapUp && session !== null && currentQuestion(session) !== undefined,
        fresh,
        ownCaptures: own.filter((id) =>
          id === captureId ||
          captured.some((c) => c.captureId === id && fresh.some((m) => m.segmentId === c.segmentId))
        )
      })
    },
    PressedSpace: ($) => {
      const session = sessionOf($)
      if (
        session === null || $.model.composing !== null || $.model.editingSection !== null ||
        $.model.editingDecision !== null
      ) {
        return $.model
      }
      if ($.model.recording !== null) return $.combine(stopRecording)
      const screen = screenOf($.model, session)
      if (
        screen === "wait" || screen === "end" || screen === "writing" || screen === "done" ||
        $.model.finishing !== null
      ) return $.model
      if (screen === "ticket") return ticketLocked($.model, session) ? $.model : $.combine(record(TICKET))
      const current = screen === "question" ? currentQuestion(session) : undefined
      return $.combine(record(current?.id ?? DISCUSSION))
    },
    PressedEnter: ($) => {
      const session = sessionOf($)
      const current = session === null || screenOf($.model, session) !== "question"
        ? undefined
        : currentQuestion(session)
      if (
        session === null || current === undefined || $.model.composing !== null ||
        answersOf(session, current.id).length === 0
      ) {
        return $.model
      }
      return $.combine(finish(current.id))
    }
  },
  subscriptions: ({ model, queries }) => [
    ...(AsyncResult.isSuccess(queries.session) ? markedOf(model, queries.session.value) : []).map(({ mark }) =>
      Subscription.make(
        `fresh:${mark.segmentId}`,
        [mark.segmentId, mark.until, mark.phase === "restored"],
        ([segmentId, until, restored]) =>
          Stream.fromEffect(Effect.gen(function*() {
            const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis)
            if (until === null) return SessionPageMessage.TimedFresh({ segmentId, until: now + FRESH_MS })
            if (until <= now) return SessionPageMessage.ExpiredFresh({ segmentId })
            if (restored) return SessionPageMessage.TimedFresh({ segmentId, until })
            yield* Effect.sleep(until - now)
            return SessionPageMessage.ExpiredFresh({ segmentId })
          }))
      )
    ),
    AsyncResult.isSuccess(queries.session) && queries.session.value.capture &&
    Subscription.make("capture", queries.session.value.capture.id, () =>
      Stream.tick("1 second").pipe(
        Stream.mapEffect(() => Effect.clockWith((clock) => clock.currentTimeMillis)),
        Stream.map((now) => SessionPageMessage.TickedCapture({ now }))
      )),
    AsyncResult.isSuccess(queries.session) &&
    (waitingForGrill(model, queries.session.value) || writingFirstDraft(queries.session.value)) &&
    Subscription.make("grill-clock", queries.session.value.id, () =>
      Stream.tick("1 second").pipe(
        Stream.mapEffect(() => Effect.clockWith((clock) => clock.currentTimeMillis)),
        Stream.map((now) => SessionPageMessage.TickedGrill({ now }))
      )),
    model.changed.length > 0 &&
    Subscription.make(
      "changed",
      model.changed.join("|"),
      () => Stream.fromEffect(Effect.sleep(CHANGED_MS).pipe(Effect.as(SessionPageMessage.ExpiredChanged())))
    ),
    model.recording !== null && model.recording.live &&
    Subscription.make("levels", model.recording.target, () =>
      Stream.unwrap(Effect.gen(function*() {
        const recorder = yield* Recorder
        return recorder.levels
      })).pipe(
        Stream.map(({ elapsedMs, level }) => SessionPageMessage.MeasuredLevel({ elapsedMs, level }))
      ))
  ],
  head: ({ props, queries }) => [
    Head.title(AsyncResult.isSuccess(queries.session) ? queries.session.value.issue.title : `Session ${props.id}`)
  ],
  view
})

export const SessionPage = SessionPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      StartRecording.layer,
      StopAndTranscribe.layer,
      CancelRecording.layer,
      RememberCodeOpen.layer,
      StartCapture.layer,
      ImportCapture.layer,
      RunAction.layer,
      GetSession.layer,
      GetConfig.layer
    ).pipe(
      Layer.provide(Api.layer)
    )
  )
)
