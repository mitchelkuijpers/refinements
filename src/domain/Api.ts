import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { Backlog, Project, Triage } from "./Project.ts"
import { Config, Draft, Language, Session, SessionSummary } from "./Session.ts"

// The contract between the UI and our server. The server implements it in
// server/Http.ts and the UI derives its client from it (src/services/Api.ts),
// so a route, a payload or an error can't drift between the two.

// Every error the server can answer with carries a message for the team.
export class BadRequest extends Schema.TaggedError<BadRequest, { readonly brand: unique symbol }>()("BadRequest", {
  message: Schema.String
}, { httpApiStatus: 400 }) {}

export class SessionNotFound extends Schema.TaggedError<SessionNotFound, { readonly brand: unique symbol }>()("SessionNotFound", {
  id: Schema.String
}, { httpApiStatus: 404 }) {
  override get message() {
    return `Session ${this.id} not found`
  }
}

export class NoSpeech extends Schema.TaggedError<NoSpeech, { readonly brand: unique symbol }>()("NoSpeech", {}, { httpApiStatus: 422 }) {
  override get message() {
    return "Hex didn't hear any speech in that recording."
  }
}

export class GitLabError extends Schema.TaggedError<GitLabError, { readonly brand: unique symbol }>()("GitLabError", {
  message: Schema.String
}, { httpApiStatus: 502 }) {}

export class ClaudeError extends Schema.TaggedError<ClaudeError, { readonly brand: unique symbol }>()("ClaudeError", {
  message: Schema.String
}, { httpApiStatus: 502 }) {}

export class HexError extends Schema.TaggedError<HexError, { readonly brand: unique symbol }>()("HexError", {
  message: Schema.String
}, { httpApiStatus: 502 }) {}

// Any of the above: the client shows its message as is.
export const ServerError = Schema.Union([BadRequest, SessionNotFound, NoSpeech, GitLabError, ClaudeError, HexError])
export type ServerError = typeof ServerError.Type

const sessionId = { id: Schema.String }

export class SystemGroup extends HttpApiGroup.make("system")
  .add(HttpApiEndpoint.get("config", "/config", { success: Config }))
  .add(HttpApiEndpoint.get("projects", "/projects", {
    query: { search: Schema.String },
    success: Schema.Array(Project),
    error: GitLabError
  }))
  .add(HttpApiEndpoint.get("backlog", "/backlog", {
    query: { project: Schema.String },
    success: Backlog,
    error: [BadRequest, GitLabError]
  }))
  .add(HttpApiEndpoint.post("triage", "/triage", {
    payload: Schema.Struct({ project: Schema.String, language: Language }),
    success: Triage,
    error: [GitLabError, ClaudeError]
  }))
{}

export class SessionsGroup extends HttpApiGroup.make("sessions")
  .add(HttpApiEndpoint.get("list", "/sessions", { success: Schema.Array(SessionSummary) }))
  .add(HttpApiEndpoint.post("create", "/sessions", {
    payload: Schema.Struct({ issue: Schema.String, repoPath: Schema.String, language: Language }),
    success: Session,
    error: GitLabError
  }))
  .add(HttpApiEndpoint.get("get", "/sessions/:id", {
    params: sessionId,
    success: Session,
    error: SessionNotFound
  }))
  // The recording goes up as raw bytes; `mime` says what the browser recorded.
  .add(HttpApiEndpoint.post("record", "/sessions/:id/recordings", {
    params: sessionId,
    query: {
      ms: Schema.FiniteFromString,
      mime: Schema.String,
      question: Schema.optionalKey(Schema.String)
    },
    payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
    success: Session,
    error: [SessionNotFound, NoSpeech, HexError]
  }))
  .add(HttpApiEndpoint.post("note", "/sessions/:id/notes", {
    params: sessionId,
    payload: Schema.Struct({ text: Schema.String, question: Schema.NullOr(Schema.String) }),
    success: Session,
    error: [SessionNotFound, BadRequest]
  }))
  .add(HttpApiEndpoint.post("grill", "/sessions/:id/grill", {
    params: sessionId,
    success: Session,
    error: SessionNotFound
  }))
  .add(HttpApiEndpoint.post("draft", "/sessions/:id/draft", {
    params: sessionId,
    success: Session,
    error: SessionNotFound
  }))
  .add(HttpApiEndpoint.put("saveDraft", "/sessions/:id/draft", {
    params: sessionId,
    payload: Draft,
    success: Session,
    error: SessionNotFound
  }))
  .add(HttpApiEndpoint.post("skip", "/sessions/:id/questions/:question/skip", {
    params: { ...sessionId, question: Schema.String },
    success: Session,
    error: SessionNotFound
  }))
  .add(HttpApiEndpoint.put("language", "/sessions/:id/language", {
    params: sessionId,
    payload: Schema.Struct({ language: Language }),
    success: Session,
    error: SessionNotFound
  }))
  .add(HttpApiEndpoint.post("publish", "/sessions/:id/publish", {
    params: sessionId,
    success: Session,
    error: [SessionNotFound, BadRequest, GitLabError]
  }))
{}

export class RefinementsApi extends HttpApi.make("refinements")
  .add(SystemGroup)
  .add(SessionsGroup)
  .prefix("/api")
{}
