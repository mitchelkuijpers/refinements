import { Config, Effect, Layer, Option, Redacted, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { IssueTrackerError } from "../src/domain/Api.ts"
import { makeCheckout } from "./Checkout.ts"
import { type IssueRef, IssueTracker, LabelsConfig } from "./IssueTracker.ts"

export const parseIssueRef = (input: string): Effect.Effect<IssueRef, IssueTrackerError> => {
  const trimmed = input.trim()
  const short = trimmed.match(/^([\w.-]+(?:\/[\w.-]+)+)#(\d+)$/)
  if (short) return Effect.succeed({ projectPath: short[1]!, iid: Number(short[2]) })
  const match = URL.parse(trimmed)?.pathname.match(/^\/(.+?)\/-\/(?:issues|work_items)\/(\d+)/)
  if (match) return Effect.succeed({ projectPath: match[1]!, iid: Number(match[2]) })
  return Effect.fail(
    new IssueTrackerError({
      message: "That doesn't look like a GitLab issue. Paste its URL, or write group/project#123."
    })
  )
}

const Author = Schema.Struct({ name: Schema.String })

const GitLabIssue = Schema.Struct({
  iid: Schema.Int,
  title: Schema.String,
  description: Schema.NullOr(Schema.String),
  labels: Schema.Array(Schema.String),
  web_url: Schema.String,
  author: Author
})

const GitLabNote = Schema.Struct({
  id: Schema.Int,
  body: Schema.String,
  system: Schema.Boolean,
  created_at: Schema.String,
  author: Author
})

const GitLabProject = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  path_with_namespace: Schema.String,
  namespace: Schema.Struct({ full_path: Schema.String })
})

const GitLabListedIssue = Schema.Struct({
  iid: Schema.Int,
  title: Schema.String,
  web_url: Schema.String
})

const GitLabIssueStatistics = Schema.Struct({
  statistics: Schema.Struct({ counts: Schema.Struct({ opened: Schema.Int }) })
})

const GitLabLink = Schema.Struct({
  iid: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  web_url: Schema.String,
  references: Schema.Struct({ full: Schema.String }),
  link_type: Schema.String
})

const issuePath = (projectPath: string, iid: number) => `/projects/${encodeURIComponent(projectPath)}/issues/${iid}`

export const layer = Layer.effect(
  IssueTracker,
  Effect.gen(function*() {
    const base = (yield* Config.String("GITLAB_URL").pipe(Config.withDefault("https://gitlab.com"))).replace(/\/$/, "")
    const token = yield* Config.Redacted("GITLAB_TOKEN").pipe(
      Config.option,
      Effect.map(Option.filter((t) => Redacted.value(t) !== ""))
    )
    const labels = yield* LabelsConfig
    const checkout = yield* makeCheckout

    const notConfigured = new IssueTrackerError({ message: "GITLAB_TOKEN is not set. Add it to .env and restart." })
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest(HttpClientRequest.prependUrl(`${base}/api/v4`))
    )

    const execute = (
      request: HttpClientRequest.HttpClientRequest
    ): Effect.Effect<HttpClientResponse.HttpClientResponse, IssueTrackerError> =>
      Option.match(token, {
        onNone: () => Effect.fail(notConfigured),
        onSome: (t) =>
          client.execute(HttpClientRequest.setHeader(request, "PRIVATE-TOKEN", Redacted.value(t))).pipe(
            Effect.mapError((error) => new IssueTrackerError({ message: `Can't reach GitLab: ${error.message}` })),
            Effect.filterOrElse(
              (response) => response.status < 400,
              (response) =>
                response.text.pipe(
                  Effect.orElseSucceed(() => ""),
                  Effect.flatMap((body) =>
                    Effect.fail(
                      new IssueTrackerError({ message: `GitLab answered ${response.status}: ${body.slice(0, 300)}` })
                    )
                  )
                )
            )
          )
      })

    const get = <A>(schema: Schema.ConstraintDecoder<A>, url: string, urlParams?: Record<string, string>) =>
      execute(HttpClientRequest.get(url, urlParams ? { urlParams } : undefined)).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
        Effect.mapError((error) =>
          error._tag === "IssueTrackerError"
            ? error
            : new IssueTrackerError({ message: `GitLab sent something unexpected: ${error.message}` })
        )
      )

    const send = (method: "PUT" | "POST", url: string, body: unknown) =>
      execute(HttpClientRequest.make(method)(url).pipe(HttpClientRequest.bodyJsonUnsafe(body))).pipe(Effect.asVoid)

    return IssueTracker.of({
      provider: "gitlab",
      configured: Option.isSome(token),
      labels,
      fetchIssue: Effect.fn("GitLab.fetchIssue")(function*(reference) {
        const { iid, projectPath } = yield* parseIssueRef(reference)
        const [issue, notes] = yield* Effect.all([
          get(GitLabIssue, issuePath(projectPath, iid)),
          get(Schema.Array(GitLabNote), `${issuePath(projectPath, iid)}/notes`, { sort: "asc", per_page: "100" })
        ], { concurrency: 2 })
        return {
          provider: "gitlab" as const,
          webUrl: issue.web_url,
          projectPath,
          iid: issue.iid,
          title: issue.title,
          description: issue.description ?? "",
          labels: issue.labels,
          author: issue.author.name,
          comments: notes.filter((n) => !n.system).map((n) => ({
            author: n.author.name,
            body: n.body,
            at: n.created_at,
            url: `${issue.web_url}#note_${n.id}`
          }))
        }
      }),
      updateIssue: (projectPath, iid, draft) =>
        send("PUT", issuePath(projectPath, iid), {
          title: draft.title,
          description: draft.description,
          add_labels: labels.refined,
          remove_labels: labels.toRefine
        }),
      addNote: (projectPath, iid, body) => send("POST", `${issuePath(projectPath, iid)}/notes`, { body }),
      listProjects: Effect.fn("GitLab.listProjects")(function*(search) {
        const query: Record<string, string> = {
          membership: "true",
          simple: "true",
          order_by: "last_activity_at",
          per_page: "30",
          ...(search.trim() !== "" ? { search: search.trim() } : {})
        }
        const projects = yield* get(Schema.Array(GitLabProject), "/projects", query)
        return yield* Effect.forEach(
          projects,
          (project) =>
            get(GitLabIssueStatistics, `/projects/${project.id}/issues_statistics`, { labels: labels.toRefine }).pipe(
              Effect.map((stats) => ({
                path: project.path_with_namespace,
                name: project.name,
                group: project.namespace.full_path,
                toRefine: stats.statistics.counts.opened
              }))
            ),
          { concurrency: 8 }
        )
      }),
      listCandidates: Effect.fn("GitLab.listCandidates")(function*(projectPath) {
        const issues = yield* get(
          Schema.Array(GitLabListedIssue),
          `/projects/${encodeURIComponent(projectPath)}/issues`,
          {
            state: "opened",
            labels: labels.toRefine,
            order_by: "created_at",
            sort: "asc",
            per_page: "50"
          }
        )
        return yield* Effect.forEach(
          issues,
          (issue) =>
            get(Schema.Array(GitLabLink), `${issuePath(projectPath, issue.iid)}/links`).pipe(
              Effect.map((links) => ({
                iid: issue.iid,
                title: issue.title,
                webUrl: issue.web_url,
                blockedBy: links
                  .filter((link) => link.link_type === "is_blocked_by" && link.state === "opened")
                  .map((link) => ({ reference: link.references.full, title: link.title, webUrl: link.web_url }))
              }))
            ),
          { concurrency: 8 }
        )
      }),
      checkoutProject: (projectPath) =>
        checkout({
          projectPath,
          directory: projectPath,
          remote: `${base}/${projectPath}.git`,
          username: "oauth2",
          token,
          tokenSetting: "GITLAB_TOKEN"
        })
    })
  })
)
