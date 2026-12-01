import { Query } from "@effect/ui"
import { Schema } from "effect"

// One refinement session: a GitLab issue, everything the team said about it,
// the questions Claude asked, and the refined ticket it drafted.

export const Language = Schema.Literals(["nl", "en"])
export type Language = typeof Language.Type

export const Issue = Schema.Struct({
  webUrl: Schema.String,
  projectPath: Schema.String,
  iid: Schema.Finite,
  title: Schema.String,
  description: Schema.String,
  labels: Schema.Array(Schema.String),
  author: Schema.String,
  comments: Schema.Array(Schema.Struct({ author: Schema.String, body: Schema.String }))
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
  durationMs: Schema.Finite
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
  // Optional HTML from Claude (a table, diagram or chart) that explains the
  // question. Rendered in a sandboxed frame, never in the page itself.
  explanation: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: QuestionStatus
})
export type Question = typeof Question.Type

export const AgentStatus = Schema.Literals(["idle", "grilling", "drafting", "failed"])
export type AgentStatus = typeof AgentStatus.Type

export const Agent = Schema.Struct({
  status: AgentStatus,
  // What the agent is doing right now, e.g. "Reading src/orders/cancel.ts".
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
  agent: Agent,
  draft: Schema.NullOr(Draft),
  publishedAt: Schema.NullOr(Schema.String)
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
  gitlabConfigured: Schema.Boolean,
  hexAvailable: Schema.Boolean,
  hexDetail: Schema.String,
  defaultRepoPath: Schema.String
})
export type Config = typeof Config.Type

export class ApiError extends Schema.TaggedError<ApiError, { readonly brand: unique symbol }>()("ApiError", {
  message: Schema.String
}) {}

export const SessionsTag = Query.Tag("sessions")

export const isBusy = (agent: Agent) => agent.status === "grilling" || agent.status === "drafting"

export const reference = (issue: Issue) => `${issue.projectPath}#${issue.iid}`
