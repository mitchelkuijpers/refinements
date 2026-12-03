import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { Backlog, Project, Triage } from "./Project.ts"
import { Config, DecisionStatus, Draft, GrillAsk, Language, Session, SessionSummary } from "./Session.ts"
import { MicrophoneTest, Setup } from "./Setup.ts"

export class BadRequest extends Schema.TaggedError<BadRequest, { readonly brand: unique symbol }>()("BadRequest", {
  message: Schema.String
}, { httpApiStatus: 400 }) {}

export class SessionNotFound
  extends Schema.TaggedError<SessionNotFound, { readonly brand: unique symbol }>()("SessionNotFound", {
    id: Schema.String
  }, { httpApiStatus: 404 })
{
  override get message() {
    return `Session ${this.id} not found`
  }
}

export class NoSpeech
  extends Schema.TaggedError<NoSpeech, { readonly brand: unique symbol }>()("NoSpeech", {}, { httpApiStatus: 422 })
{
  override get message() {
    return "No speech was heard in that recording."
  }
}

export class IssueTrackerError
  extends Schema.TaggedError<IssueTrackerError, { readonly brand: unique symbol }>()("IssueTrackerError", {
    message: Schema.String
  }, { httpApiStatus: 502 })
{}

export class ClaudeError extends Schema.TaggedError<ClaudeError, { readonly brand: unique symbol }>()("ClaudeError", {
  message: Schema.String
}, { httpApiStatus: 502 }) {}

export class TranscriberError
  extends Schema.TaggedError<TranscriberError, { readonly brand: unique symbol }>()("TranscriberError", {
    message: Schema.String
  }, { httpApiStatus: 502 })
{}

export const ServerError = Schema.Union([
  BadRequest,
  SessionNotFound,
  NoSpeech,
  IssueTrackerError,
  ClaudeError,
  TranscriberError
])
export type ServerError = typeof ServerError.Type

const sessionId = { id: Schema.String }

export class SystemGroup extends HttpApiGroup.make("system")
  .add(HttpApiEndpoint.get("config", "/config", { success: Config }))
  .add(HttpApiEndpoint.get("projects", "/projects", {
    query: { search: Schema.String },
    success: Schema.Array(Project),
    error: IssueTrackerError
  }))
  .add(HttpApiEndpoint.get("backlog", "/backlog", {
    query: { project: Schema.String },
    success: Backlog,
    error: [BadRequest, IssueTrackerError]
  }))
  .add(HttpApiEndpoint.post("triage", "/triage", {
    payload: Schema.Struct({ project: Schema.String, language: Language }),
    success: Triage,
    error: [IssueTrackerError, ClaudeError]
  }))
{}

export class SetupGroup extends HttpApiGroup.make("setup")
  .add(HttpApiEndpoint.get("check", "/setup", { success: Setup }))
  .add(HttpApiEndpoint.put("language", "/setup/language", {
    payload: Schema.Struct({ language: Language }),
    success: Setup
  }))
  .add(HttpApiEndpoint.post("microphone", "/setup/microphone", {
    query: { mime: Schema.String },
    payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
    success: MicrophoneTest,
    error: [BadRequest, NoSpeech, TranscriberError]
  }))
{}

export class SessionsGroup extends HttpApiGroup.make("sessions")
  .add(HttpApiEndpoint.get("list", "/sessions", { success: Schema.Array(SessionSummary) }))
  .add(HttpApiEndpoint.post("create", "/sessions", {
    payload: Schema.Struct({ issue: Schema.String, repoPath: Schema.String, language: Language }),
    success: Session,
    error: IssueTrackerError
  }))
  .add(HttpApiEndpoint.get("get", "/sessions/:id", {
    params: sessionId,
    success: Session,
    error: SessionNotFound
  }))
  .add(HttpApiEndpoint.post("record", "/sessions/:id/recordings", {
    params: sessionId,
    query: {
      ms: Schema.FiniteFromString,
      mime: Schema.String,
      question: Schema.optionalKey(Schema.String)
    },
    payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
    success: Session,
    error: [SessionNotFound, BadRequest, NoSpeech, TranscriberError]
  }))
  .add(HttpApiEndpoint.post("startCapture", "/sessions/:id/capture", {
    params: sessionId,
    payload: Schema.Struct({ question: Schema.NullOr(Schema.String), revision: Schema.optionalKey(Schema.Boolean) }),
    success: Session,
    error: [SessionNotFound, BadRequest, TranscriberError]
  }))
  .add(HttpApiEndpoint.post("importCapture", "/sessions/:id/capture/import", {
    params: sessionId,
    query: { capture: Schema.optionalKey(Schema.String) },
    success: Session,
    error: [SessionNotFound, BadRequest, NoSpeech, TranscriberError]
  }))
  .add(HttpApiEndpoint.delete("cancelCapture", "/sessions/:id/capture", {
    params: sessionId,
    success: Session,
    error: SessionNotFound
  }))
  .add(HttpApiEndpoint.post("note", "/sessions/:id/notes", {
    params: sessionId,
    payload: Schema.Struct({ text: Schema.String, question: Schema.NullOr(Schema.String) }),
    success: Session,
    error: [SessionNotFound, BadRequest]
  }))
  .add(HttpApiEndpoint.post("grill", "/sessions/:id/grill", {
    params: sessionId,
    query: { ask: Schema.optionalKey(GrillAsk) },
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
    error: [SessionNotFound, BadRequest]
  }))
  .add(HttpApiEndpoint.post("revise", "/sessions/:id/draft/revise", {
    params: sessionId,
    payload: Schema.Struct({ instruction: Schema.String }),
    success: Session,
    error: [SessionNotFound, BadRequest]
  }))
  .add(HttpApiEndpoint.post("reviseRecording", "/sessions/:id/draft/revise/recording", {
    params: sessionId,
    query: { ms: Schema.FiniteFromString, mime: Schema.String },
    payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
    success: Session,
    error: [SessionNotFound, BadRequest, NoSpeech, TranscriberError]
  }))
  .add(HttpApiEndpoint.post("skip", "/sessions/:id/questions/:question/skip", {
    params: { ...sessionId, question: Schema.String },
    success: Session,
    error: SessionNotFound
  }))
  .add(HttpApiEndpoint.post("finishQuestion", "/sessions/:id/questions/:question/done", {
    params: { ...sessionId, question: Schema.String },
    success: Session,
    error: [SessionNotFound, BadRequest]
  }))
  .add(HttpApiEndpoint.put("segment", "/sessions/:id/segments/:segment", {
    params: { ...sessionId, segment: Schema.String },
    payload: Schema.Struct({ text: Schema.String }),
    success: Session,
    error: [SessionNotFound, BadRequest]
  }))
  .add(HttpApiEndpoint.put("decision", "/sessions/:id/decisions/:decision", {
    params: { ...sessionId, decision: Schema.String },
    payload: Schema.Struct({ text: Schema.String, status: DecisionStatus }),
    success: Session,
    error: [SessionNotFound, BadRequest]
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
    error: [SessionNotFound, BadRequest, IssueTrackerError]
  }))
{}

export class RefinementsApi extends HttpApi.make("refinements")
  .add(SystemGroup)
  .add(SetupGroup)
  .add(SessionsGroup)
  .prefix("/api")
{}
