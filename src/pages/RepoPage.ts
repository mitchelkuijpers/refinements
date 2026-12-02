import { type Backlog, type Candidate, Triage, type TriageStatus } from "#domain/Project"
import { providerName } from "#domain/Provider"
import { ApiError, Language, Session, SessionsTag } from "#domain/Session"
import { GetBacklog } from "#queries/GetBacklog"
import { GetConfig } from "#queries/GetConfig"
import { Api } from "#services/Api"
import { Command, Component, Head, Router, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { failureMessage, LanguageToggle } from "../components/Bits.ts"
import { AppRoute } from "../routes.ts"

const AppNavigation = Router.navigable(AppRoute)

export const RepoPageMessage = UiSchema.TaggedEnum({
  ClickedIssue: { iid: Schema.Finite },
  ToggledLanguage: { language: Language },
  ClickedHelp: {},
  SucceededTriage: { triage: Triage },
  SucceededCreateSession: { session: Session },
  Failed: { message: Schema.String },
  ClickedDismissError: {}
})

export class StartSession extends Command.Service<StartSession>()("repo/StartSession", {
  args: { issue: Schema.String, repoPath: Schema.String, language: Language },
  success: RepoPageMessage,
  invalidates: () => [SessionsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return (input) =>
      api.createSession(input).pipe(
        Effect.match({
          onSuccess: (session) => RepoPageMessage.SucceededCreateSession({ session }),
          onFailure: (error: ApiError) => RepoPageMessage.Failed({ message: error.message })
        })
      )
  }))
}

export class RunTriage extends Command.Service<RunTriage>()("repo/RunTriage", {
  args: { project: Schema.String, language: Language },
  success: RepoPageMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return ({ language, project }) =>
      api.triage(project, language).pipe(
        Effect.match({
          onSuccess: (triage) => RepoPageMessage.SucceededTriage({ triage }),
          onFailure: (error: ApiError) => RepoPageMessage.Failed({ message: error.message })
        })
      )
  }))
}

interface Row {
  readonly candidate: Candidate
  readonly status: TriageStatus
  readonly note: string
}

const rows = (backlog: Backlog, triage: Triage | null): ReadonlyArray<Row> => {
  const byIid = new Map(triage?.issues.map((t, index) => [t.iid, { ...t, index }]) ?? [])
  const rank = (row: Row) => {
    const fromClaude = byIid.get(row.candidate.iid)?.index
    if (fromClaude !== undefined && row.status !== "blocked") return fromClaude
    return row.status === "blocked" ? 2000 : 1000
  }
  return backlog.candidates
    .map((candidate): Row => {
      const read = byIid.get(candidate.iid)
      if (candidate.blockedBy.length > 0) {
        return {
          candidate,
          status: "blocked",
          note: candidate.blockedBy.map((b) => b.reference.replace(/^.*#/, "#")).join(", ")
        }
      }
      return read ? { candidate, status: read.status, note: read.note } : { candidate, status: "ready", note: "" }
    })
    .map((row, index) => ({ row, index }))
    .sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
    .map(({ row }) => row)
}

const STATUS_TEXT: Record<TriageStatus, string> = {
  ready: "ready",
  unclear: "unclear",
  blocked: "blocked by",
  "too-big": "too big"
}

const projectName = (project: string) => project.split("/").at(-1) ?? project

export const RepoPageNoDeps = Html.component({
  name: "RepoPage",
  props: Schema.Struct({ project: Schema.String }),
  model: Schema.Struct({
    language: Schema.NullOr(Language),
    triage: Schema.NullOr(Triage),
    error: Schema.NullOr(Schema.String)
  }),
  message: RepoPageMessage,
  queries: {
    config: { query: GetConfig, args: () => ({}) },
    backlog: { query: GetBacklog, args: ({ props }) => ({ project: props.project }) }
  }
}).make({
  init: () => ({ language: null, triage: null, error: null }),
  update: ($, message) => {
    const language = $.model.language ??
      (AsyncResult.isSuccess($.queries.backlog) ? $.queries.backlog.value.language : "nl")
    return RepoPageMessage.match(message, {
      ClickedIssue: ({ iid }) => {
        const backlog = AsyncResult.isSuccess($.queries.backlog) ? $.queries.backlog.value : null
        const existing = backlog?.candidates.find((c) => c.iid === iid)?.sessionId ?? null
        if (existing !== null) {
          return $.run(AppNavigation.Session.push({ params: { id: existing } }).pipe(Command.asNoop))
        }
        const repoPath = AsyncResult.isSuccess($.queries.config) ? $.queries.config.value.defaultRepoPath : ""
        return $.evolve({ error: null }).run(
          StartSession.make({ issue: `${$.props.project}#${iid}`, repoPath, language })
        )
      },
      ToggledLanguage: ({ language }) => $.evolve({ language }),
      ClickedHelp: () => $.evolve({ error: null }).run(RunTriage.make({ project: $.props.project, language })),
      SucceededTriage: ({ triage }) => $.evolve({ triage }),
      SucceededCreateSession: ({ session }) =>
        $.run(AppNavigation.Session.push({ params: { id: session.id } }).pipe(Command.asNoop)),
      Failed: ({ message }) => $.evolve({ error: message }),
      ClickedDismissError: () => $.evolve({ error: null })
    })
  },
  head: ({ props }) => [Head.title(projectName(props.project))],
  view: (h, model) => {
    const props = h.props
    const starting = h.isRunning(StartSession)
    const triaging = h.isRunning(RunTriage)
    const backlogLanguage = AsyncResult.isSuccess(h.queries.backlog) ? h.queries.backlog.value.language : "nl"
    return h.div.class("pick backlog").children(
      h.div.class("repo-bar").children(
        h.span.class("repo-path").children(props.project),
        h.a.class("repo-change").attr("href", AppRoute.Home.href()).children("Change"),
        h.span.class("repo-bar-spacer"),
        LanguageToggle(
          h,
          model.language ?? backlogLanguage,
          (language) => RepoPageMessage.ToggledLanguage({ language })
        )
      ),
      model.error !== null &&
        h.div.class("banner error").attr("role", "alert").children(
          h.span(model.error),
          h.button.class("link").attr("type", "button").on("click", RepoPageMessage.ClickedDismissError()).children(
            "Dismiss"
          )
        ),
      AsyncResult.match(h.queries.backlog, {
        onInitial: () => h.p.class("pick-empty").children(h.span.class("spinner"), "Loading issues…"),
        onFailure: ({ cause }) => h.p.class("pick-empty error").children(failureMessage(cause)),
        onSuccess: ({ value: backlog }) => {
          const list = rows(backlog, model.triage)
          const first = list.find((r) => r.status === "ready" || r.status === "unclear") ?? null
          return h.div.class("backlog-body").children(
            h.p.class("pick-step").children(list.length === 0 ? "Nothing to refine" : `${list.length} to refine`),
            h.h1.class("pick-heading").children(list.length === 0 ? "All refined." : "Which ticket first?"),
            list.length === 0 &&
              h.p.class("pick-empty").children(
                "Give an issue the ",
                h.code(backlog.label),
                AsyncResult.isSuccess(h.queries.config)
                  ? ` label in ${providerName(h.queries.config.value.provider)} and it shows up here.`
                  : " label and it shows up here."
              ),
            model.triage !== null && model.triage.suggestion !== "" &&
              h.p.class("claude-line").children(h.b("Claude"), model.triage.suggestion),
            list.length > 0 &&
              h.ul.class("issue-list").children(
                list.map((row) =>
                  IssueRow(h, row, row === first, starting, RepoPageMessage.ClickedIssue({ iid: row.candidate.iid }))
                )
              ),
            backlog.refinedToday.length > 0 &&
              h.div.class("refined-today").children(
                h.span.class("pick-divider").children("Refined today"),
                h.ul.class("issue-list").children(
                  backlog.refinedToday.map((r) =>
                    h.li.key(`done-${r.sessionId}`).children(
                      h.a.class("issue-row done").attr("href", AppRoute.Session.href({ params: { id: r.sessionId } }))
                        .children(
                          h.span.class("status-dot done"),
                          h.span.class("issue-iid").children(`#${r.iid}`),
                          h.span.class("issue-title").children(r.title),
                          h.span.class("issue-note").children("published")
                        )
                    )
                  )
                )
              ),
            list.length > 0 &&
              h.div.class("backlog-actions").children(
                first !== null &&
                  h.button.class("button primary large").attr("type", "button").disabled(starting)
                    .on("click", RepoPageMessage.ClickedIssue({ iid: first.candidate.iid })).children(
                      starting ? h.span.class("spinner") : null,
                      starting
                        ? "Opening…"
                        : first.candidate.sessionId !== null
                        ? `Continue #${first.candidate.iid}`
                        : `Refine #${first.candidate.iid}`
                    ),
                list.length > 1 &&
                  h.button.class("button large").attr("type", "button").disabled(triaging)
                    .on("click", RepoPageMessage.ClickedHelp()).children(
                      triaging ? h.span.class("spinner") : null,
                      triaging ? "Claude is reading…" : model.triage !== null ? "Ask again ✦" : "Help me pick ✦"
                    )
              )
          )
        }
      })
    )
  }
})

const IssueRow = <M>(h: Html.H<M>, row: Row, suggested: boolean, busy: boolean, onClick: M) => {
  const { candidate, note, status } = row
  return h.li.key(String(candidate.iid)).children(
    h.button.class("issue-row", status, suggested && "suggested").attrs({ type: "button", title: candidate.title })
      .disabled(busy).on("click", onClick).children(
        h.span.class("status-dot", status),
        h.span.class("issue-iid").children(`#${candidate.iid}`),
        h.span.class("issue-title").children(candidate.title),
        h.span.class("issue-note", status).children(
          candidate.sessionId !== null && status !== "blocked"
            ? "in progress"
            : status === "blocked"
            ? [STATUS_TEXT.blocked, " ", h.b(note)]
            : note !== ""
            ? note
            : STATUS_TEXT[status]
        )
      )
  )
}

export const RepoPage = RepoPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(StartSession.layer, RunTriage.layer, GetBacklog.layer, GetConfig.layer).pipe(
      Layer.provide(Api.layer)
    )
  )
)
