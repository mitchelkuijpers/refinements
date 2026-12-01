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

export const SegmentKind = Schema.Literals(["discussion", "answer"])
export type SegmentKind = typeof SegmentKind.Type

export const Segment = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  kind: SegmentKind,
  questionId: Schema.NullOr(Schema.String),
  text: Schema.String,
  durationMs: Schema.Finite,
  speakers: Schema.optionalKey(Schema.Array(Schema.String))
})
export type Segment = typeof Segment.Type

export const CodeRef = Schema.Struct({
  path: Schema.String,
  line: Schema.NullOr(Schema.Finite),
  note: Schema.String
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

export const AgentStatus = Schema.Literals(["idle", "grilling", "drafting", "failed"])
export type AgentStatus = typeof AgentStatus.Type

export const Agent = Schema.Struct({
  status: AgentStatus,
  activity: Schema.Array(Schema.String),
  error: Schema.NullOr(Schema.String),
  readiness: Schema.Finite,
  readinessNote: Schema.String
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
  readiness: Schema.Finite,
  publishedAt: Schema.NullOr(Schema.String)
})
export type SessionSummary = typeof SessionSummary.Type

export const Config = Schema.Struct({
  provider: Provider,
  trackerConfigured: Schema.Boolean,
  transcriber: Transcriber,
  defaultRepoPath: Schema.String
})
export type Config = typeof Config.Type

export class ApiError extends Schema.TaggedError<ApiError, { readonly brand: unique symbol }>()("ApiError", {
  message: Schema.String
}) {}

export const SessionsTag = Query.Tag("sessions")

export const isBusy = (agent: Agent) => agent.status === "grilling" || agent.status === "drafting"

export const decisionsOf = (session: Session): ReadonlyArray<Decision> => session.decisions ?? []

export const replacementOf = (session: Session, decision: Decision) =>
  decision.replacedBy === null
    ? undefined
    : decisionsOf(session).find((d) => d.id === decision.replacedBy && d.status === "accepted")

export const reference = (issue: Issue) => `${issue.projectPath}#${issue.iid}`
