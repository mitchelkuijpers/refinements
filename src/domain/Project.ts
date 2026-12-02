import { Schema } from "effect"
import { Language } from "./Session.ts"

export const Project = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  group: Schema.String,
  toRefine: Schema.Finite,
  lastUsed: Schema.Boolean
})
export type Project = typeof Project.Type

export const Blocker = Schema.Struct({
  reference: Schema.String,
  title: Schema.String,
  webUrl: Schema.String
})
export type Blocker = typeof Blocker.Type

export const Candidate = Schema.Struct({
  iid: Schema.Finite,
  title: Schema.String,
  webUrl: Schema.String,
  blockedBy: Schema.Array(Blocker),
  sessionId: Schema.NullOr(Schema.String)
})
export type Candidate = typeof Candidate.Type

export const Refined = Schema.Struct({
  iid: Schema.Finite,
  title: Schema.String,
  sessionId: Schema.String
})

export const Backlog = Schema.Struct({
  project: Schema.String,
  label: Schema.String,
  language: Language,
  candidates: Schema.Array(Candidate),
  refinedToday: Schema.Array(Refined)
})
export type Backlog = typeof Backlog.Type

export const TriageStatus = Schema.Literals(["ready", "unclear", "blocked", "too-big"])
export type TriageStatus = typeof TriageStatus.Type

export const Triage = Schema.Struct({
  suggestion: Schema.String,
  issues: Schema.Array(Schema.Struct({
    iid: Schema.Finite,
    status: TriageStatus,
    note: Schema.String
  }))
})
export type Triage = typeof Triage.Type
