import { transcriberName } from "#domain/Capture"
import type { Project } from "#domain/Project"
import { signInHint } from "#domain/Provider"
import { ApiError, Session, SessionsTag, type SessionSummary } from "#domain/Session"
import { GetConfig } from "#queries/GetConfig"
import { ListProjects } from "#queries/ListProjects"
import { ListSessions } from "#queries/ListSessions"
import { Api } from "#services/Api"
import { Command, Component, Head, Router, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { failureMessage } from "../components/Bits.ts"
import { AppRoute } from "../routes.ts"

const AppNavigation = Router.navigable(AppRoute)

export const HomePageMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { value: Schema.String },
  UpdatedIssue: { value: Schema.String },
  SubmittedIssue: {},
  SucceededCreateSession: { session: Session },
  FailedCreateSession: { message: Schema.String }
})

export class CreateSession extends Command.Service<CreateSession>()("home/CreateSession", {
  args: { issue: Schema.String, repoPath: Schema.String },
  success: HomePageMessage,
  invalidates: () => [SessionsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return (input) =>
      api.createSession({ ...input, language: "nl" }).pipe(
        Effect.match({
          onSuccess: (session) => HomePageMessage.SucceededCreateSession({ session }),
          onFailure: (error: ApiError) => HomePageMessage.FailedCreateSession({ message: error.message })
        })
      )
  }))
}

const ProjectRow = <M>(h: Html.H<M>, project: Project) =>
  h.li.key(project.path).children(
    h.a.class("pick-row").attr("href", AppRoute.Repo.href({ params: { "*": project.path } })).children(
      h.span.class("pick-main").children(
        h.strong.class("pick-title").children(
          project.name,
          project.lastUsed && h.span.class("pick-badge").children("last time")
        ),
        h.span.class("pick-sub").children(project.group)
      ),
      h.span.class("pick-count", project.toRefine === 0 && "none").children(
        project.toRefine === 0 ? "none" : `${project.toRefine} to refine`
      )
    )
  )

const Unfinished = <M>(h: Html.H<M>, sessions: ReadonlyArray<SessionSummary>) =>
  h.section.class("pick-continue").children(
    h.span.class("pick-divider").children("Continue"),
    h.ul.class("pick-list").children(
      sessions.map((s) =>
        h.li.key(s.id).children(
          h.a.class("pick-row").attr("href", AppRoute.Session.href({ params: { id: s.id } })).children(
            h.span.class("pick-main").children(
              h.strong.class("pick-title").children(s.title),
              h.span.class("pick-sub").children(s.reference)
            ),
            h.span.class("pick-count").children(`${s.answered}/${s.questions}`)
          )
        )
      )
    )
  )

export const HomePageNoDeps = Html.component({
  name: "HomePage",
  model: Schema.Struct({
    search: Schema.String,
    issue: Schema.String,
    error: Schema.NullOr(Schema.String)
  }),
  message: HomePageMessage,
  queries: {
    config: { query: GetConfig, args: () => ({}) },
    projects: { query: ListProjects, debounce: "250 millis", args: ({ model }) => ({ search: model.search }) },
    sessions: { query: ListSessions, args: () => ({}) }
  }
}).make({
  init: () => ({ search: "", issue: "", error: null }),
  update: ($, message) =>
    HomePageMessage.match(message, {
      UpdatedSearch: ({ value }) => $.evolve({ search: value }),
      UpdatedIssue: ({ value }) => $.evolve({ issue: value, error: null }),
      SubmittedIssue: () => {
        if ($.model.issue.trim() === "") return $.model
        const repoPath = AsyncResult.isSuccess($.queries.config) ? $.queries.config.value.defaultRepoPath : ""
        return $.evolve({ error: null }).run(CreateSession.make({ issue: $.model.issue, repoPath }))
      },
      SucceededCreateSession: ({ session }) =>
        $.run(AppNavigation.Session.push({ params: { id: session.id } }).pipe(Command.asNoop)),
      FailedCreateSession: ({ message }) => $.evolve({ error: message })
    }),
  head: () => [Head.title("Pick a repository")],
  view: (h, model) => {
    const config = AsyncResult.isSuccess(h.queries.config) ? h.queries.config.value : null
    const projects = h.queries.projects
    const unfinished = AsyncResult.isSuccess(h.queries.sessions)
      ? h.queries.sessions.value.filter((s) => s.publishedAt === null).slice(0, 3)
      : []
    const creating = h.isRunning(CreateSession)
    const noun = config?.provider === "github" ? "repositories" : "projects"
    return h.div.class("pick").children(
      h.p.class("pick-step").children("Which repository?"),
      h.h1.class("pick-heading").children("What are we refining today?"),
      config !== null && !config.trackerConfigured &&
        h.p.class("banner error").children(
          `Not signed in: ${signInHint(config.provider)} in .env, then restart to see your ${noun}.`
        ),
      h.input.class("pick-search").attrs({
        type: "search",
        placeholder: `Search ${noun}…`,
        autocomplete: "off",
        spellcheck: "false",
        "aria-label": `Search ${noun}`
      }).value(model.search).on("input", ({ value }) => HomePageMessage.UpdatedSearch({ value })),
      AsyncResult.match(projects, {
        onInitial: () => h.p.class("pick-empty").children(h.span.class("spinner"), `Loading ${noun}…`),
        onFailure: ({ cause }) => h.p.class("pick-empty error").children(failureMessage(cause)),
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.p.class("pick-empty").children(`No ${noun} found.`)
            : h.ul.class("pick-list").children(value.map((p) => ProjectRow(h, p)))
      }),
      unfinished.length > 0 && Unfinished(h, unfinished),
      h.form.class("pick-paste").on("submit", HomePageMessage.SubmittedIssue()).children(
        h.input.attrs({
          type: "text",
          placeholder: "or paste an issue link",
          autocomplete: "off",
          spellcheck: "false",
          "aria-label": "Issue link"
        }).value(model.issue).on("input", ({ value }) => HomePageMessage.UpdatedIssue({ value })),
        model.issue.trim() !== "" &&
          h.button.class("button primary").attr("type", "submit").disabled(creating).children(
            creating ? h.span.class("spinner") : null,
            creating ? "Opening…" : "Open"
          )
      ),
      model.error !== null && h.p.class("error").attr("role", "alert").children(model.error),
      config !== null && !config.transcriber.available &&
        h.p.class("pick-warning").attr("title", config.transcriber.detail).children(
          config.transcriber.engine === "biscotti"
            ? "Biscotti isn't answering: start it and switch on its MCP server (Settings → General → MCP) to record answers."
            : "Hex isn't running: start it to record answers."
        ),
      config !== null && config.transcriber.available && config.transcriber.engine !== "hex" &&
        h.p.class("pick-engine").attr("title", config.transcriber.detail).children(
          `Recording and transcribing with ${transcriberName(config.transcriber.engine)}, with speaker labels.`
        )
    )
  }
})

export const HomePage = HomePageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(CreateSession.layer, GetConfig.layer, ListProjects.layer, ListSessions.layer).pipe(
      Layer.provide(Api.layer)
    )
  )
)
