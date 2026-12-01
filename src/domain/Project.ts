import { Schema } from "effect"

// A GitLab project the team can refine in: picked once, then the session
// stays on it until someone clicks Change.
export const Project = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  group: Schema.String,
  // Open issues with the refinement label.
  toRefine: Schema.Finite,
  // The project of the most recent session.
  lastUsed: Schema.Boolean
})
export type Project = typeof Project.Type

export const Blocker = Schema.Struct({
  reference: Schema.String,
  title: Schema.String,
  webUrl: Schema.String
})
export type Blocker = typeof Blocker.Type

// An issue waiting for refinement, with what GitLab knows about it.
export const Candidate = Schema.Struct({
  iid: Schema.Finite,
  title: Schema.String,
  webUrl: Schema.String,
  // Open "is blocked by" links; closed blockers don't count.
  blockedBy: Schema.Array(Blocker),
  // A session already started on it and not published yet.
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
  candidates: Schema.Array(Candidate),
  // Published today from this project, newest first.
  refinedToday: Schema.Array(Refined)
})
export type Backlog = typeof Backlog.Type

export const TriageStatus = Schema.Literals(["ready", "unclear", "blocked", "too-big"])
export type TriageStatus = typeof TriageStatus.Type

// Claude's read of the candidates: an order to take them in, with a word on
// the ones that aren't simply ready.
export const Triage = Schema.Struct({
  suggestion: Schema.String,
  issues: Schema.Array(Schema.Struct({
    iid: Schema.Finite,
    status: TriageStatus,
    note: Schema.String
  }))
})
export type Triage = typeof Triage.Type
