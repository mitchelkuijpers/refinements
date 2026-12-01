import { Backlog, Project, Triage } from "#domain/Project"
import { ApiError, Config, type Language, Session, SessionSummary } from "#domain/Session"
import { Context, Effect, Layer, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"

// All of the UI's I/O to our own server goes through this service. Commands
// and queries capture it; components never see it.
export class Api extends Context.Service<Api, {
  readonly config: Effect.Effect<Config, ApiError>
  readonly sessions: Effect.Effect<ReadonlyArray<SessionSummary>, ApiError>
  projects(search: string): Effect.Effect<ReadonlyArray<Project>, ApiError>
  backlog(project: string): Effect.Effect<Backlog, ApiError>
  triage(project: string, language: Language): Effect.Effect<Triage, ApiError>
  session(id: string): Effect.Effect<Session, ApiError>
  createSession(input: { issue: string; repoPath: string; language: Language }): Effect.Effect<Session, ApiError>
  uploadRecording(id: string, audio: Blob, durationMs: number, questionId: string | null): Effect.Effect<Session, ApiError>
  addNote(id: string, text: string, questionId: string | null): Effect.Effect<Session, ApiError>
  grill(id: string): Effect.Effect<Session, ApiError>
  draft(id: string): Effect.Effect<Session, ApiError>
  saveDraft(id: string, draft: { title: string; description: string }): Effect.Effect<Session, ApiError>
  skipQuestion(id: string, questionId: string): Effect.Effect<Session, ApiError>
  setLanguage(id: string, language: Language): Effect.Effect<Session, ApiError>
  publish(id: string): Effect.Effect<Session, ApiError>
}>()("refinements/Api") {
  static readonly layer = Layer.effect(
    Api,
    Effect.gen(function*() {
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api"))
      )

      // Our server answers errors as `{ _tag: "ApiError", message }`.
      const decode = <S extends Schema.Top>(schema: S) =>
      (response: HttpClientResponse.HttpClientResponse): Effect.Effect<S["Type"], unknown> =>
        (response.status >= 400
          ? HttpClientResponse.schemaBodyJson(ApiError)(response).pipe(
            Effect.catch(() => Effect.succeed(new ApiError({ message: `Server error ${response.status}` }))),
            Effect.flatMap(Effect.fail)
          )
          : HttpClientResponse.schemaBodyJson(schema)(response)) as Effect.Effect<S["Type"], unknown>

      const call = <S extends Schema.Top>(
        request: HttpClientRequest.HttpClientRequest,
        schema: S
      ): Effect.Effect<S["Type"], ApiError> => {
        const decoded: Effect.Effect<S["Type"], unknown> = client.execute(request).pipe(
          Effect.flatMap(decode(schema))
        ) as Effect.Effect<S["Type"], unknown>
        return decoded.pipe(
          Effect.mapError((error) =>
            error instanceof ApiError ? error : new ApiError({ message: "Can't reach the refinement server." })
          )
        )
      }

      const json = (method: "POST" | "PUT", url: string, body: unknown = {}) =>
        HttpClientRequest.make(method)(url).pipe(HttpClientRequest.bodyJsonUnsafe(body))

      return Api.of({
        config: call(HttpClientRequest.get("/config"), Config),
        sessions: call(HttpClientRequest.get("/sessions"), Schema.Array(SessionSummary)),
        projects: (search) =>
          call(HttpClientRequest.get("/projects", { urlParams: { search } }), Schema.Array(Project)),
        backlog: (project) => call(HttpClientRequest.get("/backlog", { urlParams: { project } }), Backlog),
        triage: (project, language) => call(json("POST", "/triage", { project, language }), Triage),
        session: (id) => call(HttpClientRequest.get(`/sessions/${id}`), Session),
        createSession: (input) => call(json("POST", "/sessions", input), Session),
        uploadRecording: (id, audio, durationMs, questionId) =>
          Effect.promise(() => audio.arrayBuffer()).pipe(
            Effect.flatMap((bytes) =>
              call(
                HttpClientRequest.post(`/sessions/${id}/recordings`, {
                  urlParams: { ms: String(Math.round(durationMs)), ...(questionId ? { question: questionId } : {}) }
                }).pipe(HttpClientRequest.bodyUint8Array(new Uint8Array(bytes), audio.type || "audio/webm")),
                Session
              )
            )
          ),
        addNote: (id, text, questionId) => call(json("POST", `/sessions/${id}/notes`, { text, question: questionId }), Session),
        grill: (id) => call(json("POST", `/sessions/${id}/grill`), Session),
        draft: (id) => call(json("POST", `/sessions/${id}/draft`), Session),
        saveDraft: (id, draft) => call(json("PUT", `/sessions/${id}/draft`, draft), Session),
        skipQuestion: (id, questionId) => call(json("POST", `/sessions/${id}/questions/${questionId}/skip`), Session),
        setLanguage: (id, language) => call(json("PUT", `/sessions/${id}/language`, { language }), Session),
        publish: (id) => call(json("POST", `/sessions/${id}/publish`), Session)
      })
    })
  )
}
