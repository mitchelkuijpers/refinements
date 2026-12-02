import { Config, Context, Effect, FileSystem, Layer, Option, Path, Redacted, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { GitLabError } from "../src/domain/Api.ts"
import type { Blocker } from "../src/domain/Project.ts"
import type { Draft, Issue } from "../src/domain/Session.ts"
import { DemoMode } from "./Demo.ts"

export interface ProjectInfo {
  readonly path: string
  readonly name: string
  readonly group: string
  readonly toRefine: number
}

export interface CandidateInfo {
  readonly iid: number
  readonly title: string
  readonly webUrl: string
  readonly blockedBy: ReadonlyArray<Blocker>
}

export interface Labels {
  readonly toRefine: string
  readonly refined: string
}

export class GitLab extends Context.Service<GitLab, {
  readonly configured: boolean
  readonly labels: Labels
  readonly fetchIssue: (reference: string) => Effect.Effect<Issue, GitLabError>
  readonly updateIssue: (projectPath: string, iid: number, draft: Draft) => Effect.Effect<void, GitLabError>
  readonly addNote: (projectPath: string, iid: number, body: string) => Effect.Effect<void, GitLabError>
  readonly listProjects: (search: string) => Effect.Effect<ReadonlyArray<ProjectInfo>, GitLabError>
  readonly listCandidates: (projectPath: string) => Effect.Effect<ReadonlyArray<CandidateInfo>, GitLabError>
  readonly checkoutProject: (projectPath: string) => Effect.Effect<string, GitLabError>
}>()("refinements/GitLab") {
  static readonly layer = Layer.unwrap(Effect.gen(function*() {
    if (yield* DemoMode) return (yield* Effect.promise(() => import("./GitLabFake.ts"))).layer
    return layerLive
  }))
}

export const LabelsConfig = Config.all({
  toRefine: Config.String("REFINEMENT_LABEL").pipe(Config.withDefault("ready-for-refinement")),
  refined: Config.String("REFINED_LABEL").pipe(Config.withDefault("ready-for-development"))
})

export const parseIssueRef = (input: string): Effect.Effect<{ projectPath: string; iid: number }, GitLabError> => {
  const trimmed = input.trim()
  const short = trimmed.match(/^([\w.-]+(?:\/[\w.-]+)+)#(\d+)$/)
  if (short) return Effect.succeed({ projectPath: short[1]!, iid: Number(short[2]) })
  const match = URL.parse(trimmed)?.pathname.match(/^\/(.+?)\/-\/(?:issues|work_items)\/(\d+)/)
  if (match) return Effect.succeed({ projectPath: match[1]!, iid: Number(match[2]) })
  return Effect.fail(
    new GitLabError({ message: "That doesn't look like a GitLab issue. Paste its URL, or write group/project#123." })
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

const GitLabNote = Schema.Struct({ body: Schema.String, system: Schema.Boolean, author: Author })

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

const layerLive = Layer.effect(
  GitLab,
  Effect.gen(function*() {
    const base = (yield* Config.String("GITLAB_URL").pipe(Config.withDefault("https://gitlab.com"))).replace(/\/$/, "")
    const token = yield* Config.Redacted("GITLAB_TOKEN").pipe(
      Config.option,
      Effect.map(Option.filter((t) => Redacted.value(t) !== ""))
    )
    const labels = yield* LabelsConfig
    const reposDir = yield* Config.String("REPOS_DIR").pipe(Config.withDefault(".repos"))
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

    const notConfigured = new GitLabError({ message: "GITLAB_TOKEN is not set. Add it to .env and restart." })
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest(HttpClientRequest.prependUrl(`${base}/api/v4`))
    )

    const execute = (
      request: HttpClientRequest.HttpClientRequest
    ): Effect.Effect<HttpClientResponse.HttpClientResponse, GitLabError> =>
      Option.match(token, {
        onNone: () => Effect.fail(notConfigured),
        onSome: (t) =>
          client.execute(HttpClientRequest.setHeader(request, "PRIVATE-TOKEN", Redacted.value(t))).pipe(
            Effect.mapError((error) => new GitLabError({ message: `Can't reach GitLab: ${error.message}` })),
            Effect.filterOrElse(
              (response) => response.status < 400,
              (response) =>
                response.text.pipe(
                  Effect.orElseSucceed(() => ""),
                  Effect.flatMap((body) =>
                    Effect.fail(
                      new GitLabError({ message: `GitLab answered ${response.status}: ${body.slice(0, 300)}` })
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
          error._tag === "GitLabError"
            ? error
            : new GitLabError({ message: `GitLab sent something unexpected: ${error.message}` })
        )
      )

    const send = (method: "PUT" | "POST", url: string, body: unknown) =>
      execute(HttpClientRequest.make(method)(url).pipe(HttpClientRequest.bodyJsonUnsafe(body))).pipe(Effect.asVoid)

    const failed = (error: { readonly message: string }) => new GitLabError({ message: error.message })

    const git = (args: ReadonlyArray<string | Redacted.Redacted>) =>
      spawner.exitCode(ChildProcess.make("git", args, { stdout: "ignore", stderr: "ignore" }))

    return GitLab.of({
      configured: Option.isSome(token),
      labels,
      fetchIssue: Effect.fn("GitLab.fetchIssue")(function*(reference) {
        const { iid, projectPath } = yield* parseIssueRef(reference)
        const [issue, notes] = yield* Effect.all([
          get(GitLabIssue, issuePath(projectPath, iid)),
          get(Schema.Array(GitLabNote), `${issuePath(projectPath, iid)}/notes`, { sort: "asc", per_page: "100" })
        ], { concurrency: 2 })
        return {
          webUrl: issue.web_url,
          projectPath,
          iid: issue.iid,
          title: issue.title,
          description: issue.description ?? "",
          labels: issue.labels,
          author: issue.author.name,
          comments: notes.filter((n) => !n.system).map((n) => ({ author: n.author.name, body: n.body }))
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
      checkoutProject: Effect.fn("GitLab.checkoutProject")(function*(projectPath) {
        const target = path.resolve(reposDir, projectPath)
        const remote = `${base}/${projectPath}.git`
        if (yield* fs.exists(path.join(target, ".git")).pipe(Effect.orElseSucceed(() => false))) {
          yield* git(["-C", target, "pull", "--ff-only", "--quiet"]).pipe(Effect.ignore)
          return target
        }
        if (Option.isNone(token)) {
          return yield* new GitLabError({ message: "GITLAB_TOKEN is needed to clone the project." })
        }
        yield* fs.makeDirectory(path.dirname(target), { recursive: true }).pipe(Effect.mapError(failed))
        const withToken = new URL(remote)
        withToken.username = "oauth2"
        withToken.password = Redacted.value(token.value)
        const code = yield* git(["clone", "--depth", "50", "--quiet", Redacted.make(withToken.toString()), target])
          .pipe(
            Effect.timeoutOrElse({
              duration: "5 minutes",
              orElse: () => Effect.fail(new GitLabError({ message: `Cloning ${projectPath} took too long.` }))
            }),
            Effect.mapError(failed)
          )
        if (code !== 0) {
          return yield* new GitLabError({ message: `Couldn't clone ${projectPath} (git exited with ${code}).` })
        }
        const removeTokenFromGitConfig = git(["-C", target, "remote", "set-url", "origin", remote])
        yield* removeTokenFromGitConfig.pipe(Effect.mapError(failed))
        return target
      })
    })
  })
)
