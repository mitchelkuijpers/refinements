import { Query } from "@effect/ui"
import { Effect, Schema } from "effect"
import { Capture, Transcriber } from "./Capture.ts"
import { Provider } from "./Provider.ts"

export const Language = Schema.Literals(["nl", "en"])
export type Language = typeof Language.Type

export const Issue = Schema.Struct({
  provider: Provider.pipe(Schema.withDecodingDefaultKey(Effect.succeed("gitlab"))),
  webUrl: Schema.String,
  projectPath: Schema.String,
  iid: Schema.Finite,
  title: Schema.String,
  description: Schema.String,
  labels: Schema.Array(Schema.String),
  author: Schema.String,
  comments: Schema.Array(Schema.Struct({
    author: Schema.String,
    body: Schema.String,
    at: Schema.optionalKey(Schema.String),
    url: Schema.optionalKey(Schema.String)
  }))
})
export type Issue = typeof Issue.Type

export const SegmentKind = Schema.Literals(["discussion", "answer", "revision"])
export type SegmentKind = typeof SegmentKind.Type

export const Segment = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  kind: SegmentKind,
  questionId: Schema.NullOr(Schema.String),
  text: Schema.String,
  durationMs: Schema.Finite,
  speakers: Schema.optionalKey(Schema.Array(Schema.String)),
  captureId: Schema.optionalKey(Schema.String)
})
export type Segment = typeof Segment.Type

export const CodeSnippet = Schema.Struct({
  start: Schema.Finite,
  lines: Schema.Array(Schema.String)
})
export type CodeSnippet = typeof CodeSnippet.Type

export const CodeRef = Schema.Struct({
  path: Schema.String,
  line: Schema.NullOr(Schema.Finite),
  note: Schema.String,
  snippet: Schema.optionalKey(CodeSnippet)
})
export type CodeRef = typeof CodeRef.Type

export const QuestionStatus = Schema.Literals(["open", "answered", "skipped"])
export type QuestionStatus = typeof QuestionStatus.Type

export const Question = Schema.Struct({
  id: Schema.String,
  round: Schema.Finite,
  text: Schema.String,
  why: Schema.String,
  codeRefs: Schema.Array(CodeRef),
  explanation: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: QuestionStatus
})
export type Question = typeof Question.Type

export const CommentSource = Schema.Struct({
  author: Schema.String,
  at: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String)
})
export type CommentSource = typeof CommentSource.Type

export const DecisionStatus = Schema.Literals(["proposed", "accepted", "rejected"])
export type DecisionStatus = typeof DecisionStatus.Type

export const Decision = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  questionId: Schema.NullOr(Schema.String),
  fromComment: Schema.NullOr(CommentSource),
  differsFrom: Schema.NullOr(Schema.Struct({ comment: CommentSource, note: Schema.String })),
  replacedBy: Schema.NullOr(Schema.String),
  status: DecisionStatus
})
export type Decision = typeof Decision.Type

export const ChecklistKey = Schema.Literals(["goal", "scope", "outOfScope", "acceptance", "technical"])
export type ChecklistKey = typeof ChecklistKey.Type

export const CHECKLIST: ReadonlyArray<{ readonly key: ChecklistKey; readonly label: string }> = [
  { key: "goal", label: "Goal and context" },
  { key: "scope", label: "Scope" },
  { key: "outOfScope", label: "Out of scope" },
  { key: "acceptance", label: "Acceptance criteria" },
  { key: "technical", label: "Technical notes" }
]

export const ChecklistItem = Schema.Struct({
  key: ChecklistKey,
  clear: Schema.Boolean,
  note: Schema.String
})
export type ChecklistItem = typeof ChecklistItem.Type

export const GrillAsk = Schema.Literals(["next", "open", "more"])
export type GrillAsk = typeof GrillAsk.Type

export const AgentStatus = Schema.Literals(["idle", "grilling", "drafting", "revising", "failed"])
export type AgentStatus = typeof AgentStatus.Type

export const Agent = Schema.Struct({
  status: AgentStatus,
  activity: Schema.Array(Schema.String),
  error: Schema.NullOr(Schema.String),
  startedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  checklist: Schema.optionalKey(Schema.Array(ChecklistItem))
})
export type Agent = typeof Agent.Type

export const Draft = Schema.Struct({
  title: Schema.String,
  description: Schema.String
})
export type Draft = typeof Draft.Type

export const Session = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  issue: Issue,
  repoPath: Schema.String,
  language: Language,
  transcript: Schema.Array(Segment),
  questions: Schema.Array(Question),
  decisions: Schema.optionalKey(Schema.Array(Decision)),
  agent: Agent,
  draft: Schema.NullOr(Draft),
  draftDecisions: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Schema.String, text: Schema.String }))),
  publishedAt: Schema.NullOr(Schema.String),
  capture: Schema.optionalKey(Schema.NullOr(Capture))
})
export type Session = typeof Session.Type

export const SessionSummary = Schema.Struct({
  id: Schema.String,
  updatedAt: Schema.String,
  title: Schema.String,
  reference: Schema.String,
  questions: Schema.Finite,
  answered: Schema.Finite,
  clear: Schema.Finite,
  publishedAt: Schema.NullOr(Schema.String)
})
export type SessionSummary = typeof SessionSummary.Type

export const Config = Schema.Struct({
  provider: Provider,
  trackerConfigured: Schema.Boolean,
  labels: Schema.Struct({ toRefine: Schema.String, refined: Schema.String }),
  transcriber: Transcriber,
  claudeReady: Schema.Boolean,
  language: Schema.NullOr(Language),
  defaultRepoPath: Schema.String
})
export type Config = typeof Config.Type

export class ApiError extends Schema.TaggedError<ApiError, { readonly brand: unique symbol }>()("ApiError", {
  message: Schema.String
}) {}

export const SessionsTag = Query.Tag("sessions")

export interface ChecklistLine extends ChecklistItem {
  readonly label: string
}

export const checklistOf = (session: Session): ReadonlyArray<ChecklistLine> =>
  CHECKLIST.map(({ key, label }) => {
    const item = session.agent.checklist?.find((i) => i.key === key)
    return { key, label, clear: item?.clear ?? false, note: item?.note ?? "" }
  })

export const hasChecklist = (session: Session) => session.agent.checklist !== undefined

export const clearCount = (session: Session) => checklistOf(session).filter((i) => i.clear).length

export const isBusy = (agent: Agent) =>
  agent.status === "grilling" || agent.status === "drafting" || agent.status === "revising"

export const decisionsOf = (session: Session): ReadonlyArray<Decision> => session.decisions ?? []

export const replacementOf = (session: Session, decision: Decision) =>
  decision.replacedBy === null
    ? undefined
    : decisionsOf(session).find((d) => d.id === decision.replacedBy && d.status === "accepted")

export const liveDecisions = (session: Session) =>
  decisionsOf(session).filter((d) => d.status === "accepted" && replacementOf(session, d) === undefined)

export const decisionSnapshot = (session: Session) => liveDecisions(session).map(({ id, text }) => ({ id, text }))

export const draftDecisionChanges = (session: Session) => {
  if (session.draft === null || session.draftDecisions === undefined) return 0
  const before = new Map(session.draftDecisions.map((d) => [d.id, d.text]))
  const now = decisionSnapshot(session)
  const addedOrChanged = now.filter((d) => before.get(d.id) !== d.text).length
  const removed = session.draftDecisions.filter((d) => !now.some((n) => n.id === d.id)).length
  return addedOrChanged + removed
}

export const DECISIONS_MARKER = "<!-- refinements:decisions -->"

export const isEarlierRefinement = (comment: { readonly body: string }) => comment.body.includes(DECISIONS_MARKER)

export const sameComment = (a: CommentSource, b: CommentSource) =>
  a.url !== null && b.url !== null ? a.url === b.url : a.author === b.author && a.at === b.at

export const commentNumber = (session: Session, source: CommentSource) =>
  session.issue.comments.findIndex((c) =>
    sameComment({ author: c.author, at: c.at ?? null, url: c.url ?? null }, source)
  ) + 1

export const shortDate = (iso: string, language: Language) =>
  new Date(iso).toLocaleDateString(language === "nl" ? "nl-NL" : "en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC"
  })

export const reference = (issue: Issue) => `${issue.projectPath}#${issue.iid}`
