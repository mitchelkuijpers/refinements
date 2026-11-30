import { ApiError, Language, Session, SessionsTag, type SessionSummary } from "#domain/Session"
import { GetConfig } from "#queries/GetConfig"
import { ListSessions } from "#queries/ListSessions"
import { Api } from "#services/Api"
import { Command, Component, Head, Router, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { LanguageToggle, Readiness, relativeTime } from "../components/Bits.ts"
import { AppRoute } from "../routes.ts"

const AppNavigation = Router.navigable(AppRoute)

export const HomePageMessage = UiSchema.TaggedEnum({
  UpdatedIssue: { value: Schema.String },
  UpdatedRepoPath: { value: Schema.String },
  ToggledLanguage: { language: Language },
  SubmittedStartForm: {},
  SucceededCreateSession: { session: Session },
  FailedCreateSession: { message: Schema.String }
})

export class CreateSession extends Command.Service<CreateSession>()("home/CreateSession", {
  args: { issue: Schema.String, repoPath: Schema.String, language: Language },
  success: HomePageMessage,
  invalidates: () => [SessionsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return (input) =>
      api.createSession(input).pipe(
        Effect.match({
          onSuccess: (session) => HomePageMessage.SucceededCreateSession({ session }),
          onFailure: (error: ApiError) => HomePageMessage.FailedCreateSession({ message: error.message })
        })
      )
  }))
}

const SessionCard = <M>(h: Html.H<M>, session: SessionSummary) =>
  h.li.key(session.id).children(
    h.a.class("session-card").attr("href", AppRoute.Session.href({ params: { id: session.id } })).children(
      h.div.class("session-card-main").children(
        h.span.class("ref").children(session.reference),
        h.strong.class("session-card-title").children(session.title),
        h.span.class("muted small").children(
          `${session.answered}/${session.questions} answered · ${relativeTime(session.updatedAt)}`,
          session.publishedAt !== null && h.span.class("pill pill-ok").children("Published")
        )
      ),
      Readiness(h, session.readiness, "small")
    )
  )

export const HomePageNoDeps = Html.component({
  name: "HomePage",
  model: Schema.Struct({
    issue: Schema.String,
    repoPath: Schema.NullOr(Schema.String),
    language: Language,
    error: Schema.NullOr(Schema.String)
  }),
  message: HomePageMessage,
  queries: {
    config: { query: GetConfig, args: () => ({}) },
    sessions: { query: ListSessions, args: () => ({}) }
  }
}).make({
  init: () => ({ issue: "", repoPath: null, language: "nl" as const, error: null }),
  update: ($, message) =>
    HomePageMessage.match(message, {
      UpdatedIssue: ({ value }) => $.evolve({ issue: value, error: null }),
      UpdatedRepoPath: ({ value }) => $.evolve({ repoPath: value }),
      ToggledLanguage: ({ language }) => $.evolve({ language }),
      SubmittedStartForm: () => {
        if ($.model.issue.trim() === "") return $.evolve({ error: "Paste a GitLab issue URL first." })
        const fallback = AsyncResult.isSuccess($.queries.config) ? $.queries.config.value.defaultRepoPath : ""
        return $.evolve({ error: null }).run(
          CreateSession.make({ issue: $.model.issue, repoPath: $.model.repoPath ?? fallback, language: $.model.language })
        )
      },
      SucceededCreateSession: ({ session }) =>
        $.run(AppNavigation.Session.push({ params: { id: session.id } }).pipe(Command.asNoop)),
      FailedCreateSession: ({ message }) => $.evolve({ error: message })
    }),
  head: () => [Head.title("New refinement")],
  view: (h, model) => {
    const config = AsyncResult.isSuccess(h.queries.config) ? h.queries.config.value : null
    const creating = h.isRunning(CreateSession)
    return h.div.class("home").children(
      h.section.class("hero").children(
        h.p.class("eyebrow").children("Backlog refinement"),
        h.h1.class("display").children("Talk it through.", h.br, h.em("Get grilled."), h.br, "Ship a better ticket."),
        h.p.class("lede").children(
          "Open a GitLab issue, talk about it out loud, and let Claude question you with the actual source code in hand. ",
          "Your answers become the refined ticket."
        )
      ),
      h.form.class("card start-form").attr("aria-label", "Start a refinement")
        .on("submit", HomePageMessage.SubmittedStartForm()).children(
          h.label.class("field").children(
            h.span.class("label").children("GitLab issue"),
            h.input.attrs({
              type: "text",
              name: "issue",
              placeholder: "https://gitlab.com/group/project/-/issues/123",
              autocomplete: "off",
              spellcheck: "false"
            }).value(model.issue).on("input", ({ value }) => HomePageMessage.UpdatedIssue({ value }))
          ),
          h.label.class("field").children(
            h.span.class("label").children("Source code ", h.span.class("muted").children("(optional)")),
            h.input.attrs({
              type: "text",
              name: "repo",
              placeholder: "Local checkout, e.g. ~/code/project. Empty: clone the issue's project.",
              autocomplete: "off",
              spellcheck: "false"
            }).value(model.repoPath ?? config?.defaultRepoPath ?? "")
              .on("input", ({ value }) => HomePageMessage.UpdatedRepoPath({ value }))
          ),
          h.div.class("form-row").children(
            h.div.class("field inline").children(
              h.span.class("label").children("Ticket language"),
              LanguageToggle(h, model.language, (language) => HomePageMessage.ToggledLanguage({ language }))
            ),
            h.button.class("button primary large").attr("type", "submit").disabled(creating).children(
              creating ? h.span.class("spinner") : null,
              creating ? "Fetching issue…" : "Start refinement"
            )
          ),
          model.error !== null && h.p.class("error").attr("role", "alert").children(model.error),
          h.div.class("status-row").children(
            StatusChip(h, "Hex", config?.hexAvailable ?? null, config?.hexDetail ?? ""),
            StatusChip(h, "GitLab", config?.gitlabConfigured ?? null, config?.gitlabConfigured ? "Token set" : "Set GITLAB_TOKEN in .env")
          )
        ),
      AsyncResult.isSuccess(h.queries.sessions) && h.queries.sessions.value.length > 0 &&
        h.section.class("recent").children(
          h.h2.class("section-title").children("Recent sessions"),
          h.ul.class("session-list").children(h.queries.sessions.value.map((s) => SessionCard(h, s)))
        )
    )
  }
})

const StatusChip = <M>(h: Html.H<M>, name: string, ok: boolean | null, detail: string) =>
  h.span.class("status-chip", ok === true && "ok", ok === false && "bad").attr("title", detail).children(
    h.span.class("dot"),
    name,
    h.span.class("muted").children(ok === null ? "checking…" : ok ? "ready" : "not found")
  )

export const HomePage = HomePageNoDeps.pipe(
  Component.provide(Layer.mergeAll(CreateSession.layer, GetConfig.layer, ListSessions.layer).pipe(Layer.provide(Api.layer)))
)
