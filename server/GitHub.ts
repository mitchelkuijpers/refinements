import { Config, Effect, Layer, Option, Redacted, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { IssueTrackerError } from "../src/domain/Api.ts"
import { makeCheckout } from "./Checkout.ts"
import { type IssueRef, IssueTracker, LabelsConfig } from "./IssueTracker.ts"

const REPOSITORY = /^[\w.-]+\/[\w.-]+$/

const isRepository = (projectPath: string) =>
  REPOSITORY.test(projectPath) && projectPath.split("/").every((part) => part !== "." && part !== "..")

export const parseIssueRef = (input: string): Effect.Effect<IssueRef, IssueTrackerError> => {
  const trimmed = input.trim()
  const match = trimmed.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/) ??
    URL.parse(trimmed)?.pathname.match(/^\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/)
  if (match && isRepository(match[1]!)) return Effect.succeed({ projectPath: match[1]!, iid: Number(match[2]) })
  return Effect.fail(
    new IssueTrackerError({
      message: "That doesn't look like a GitHub issue. Paste its URL, or write owner/repo#123."
    })
  )
}

export const apiUrls = (webUrl: string, apiUrl: Option.Option<string>) => {
  const web = webUrl.replace(/\/$/, "")
  const host = URL.parse(web)?.hostname ?? ""
  const derived = host === "github.com"
    ? "https://api.github.com"
    : host.endsWith(".ghe.com")
    ? `https://api.${host}`
    : `${web}/api/v3`
  const rest = Option.getOrElse(apiUrl, () => derived).replace(/\/$/, "")
  return { web, host, rest, graphql: `${rest.replace(/\/v3$/, "")}/graphql` }
}

const User = Schema.NullOr(Schema.Struct({ login: Schema.String }))

const Label = Schema.Union([
  Schema.String,
  Schema.Struct({ name: Schema.optionalKey(Schema.NullOr(Schema.String)) })
])

const GitHubIssue = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  body: Schema.optionalKey(Schema.NullOr(Schema.String)),
  labels: Schema.Array(Label),
  html_url: Schema.String,
  user: User,
  pull_request: Schema.optionalKey(Schema.Unknown)
})

const GitHubComment = Schema.Struct({
  body: Schema.optionalKey(Schema.NullOr(Schema.String)),
  user: User
})

const GitHubListedIssue = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  html_url: Schema.String,
  pull_request: Schema.optionalKey(Schema.Unknown),
  issue_dependencies_summary: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ total_blocked_by: Schema.Int }))
  )
})

const GitHubBlocker = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  html_url: Schema.String
})

const GraphQlErrors = Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Struct({ message: Schema.String }))))

const RepositoryPage = Schema.Struct({
  data: Schema.optionalKey(Schema.NullOr(Schema.Struct({
    viewer: Schema.Struct({
      repositories: Schema.Struct({
        pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.NullOr(Schema.String) }),
        nodes: Schema.Array(Schema.NullOr(Schema.Struct({
          name: Schema.String,
          nameWithOwner: Schema.String,
          owner: Schema.Struct({ login: Schema.String })
        })))
      })
    })
  }))),
  errors: GraphQlErrors
})

type RepositoryPageData = NonNullable<(typeof RepositoryPage.Type)["data"]>

const IssueCounts = Schema.Struct({
  data: Schema.optionalKey(Schema.NullOr(Schema.Record(
    Schema.String,
    Schema.NullOr(Schema.Struct({ issues: Schema.Struct({ totalCount: Schema.Int }) }))
  ))),
  errors: GraphQlErrors
})

const REPOSITORIES_QUERY = `query($first: Int!, $after: String) {
  viewer {
    repositories(
      first: $first
      after: $after
      orderBy: { field: PUSHED_AT, direction: DESC }
      affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]
      ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]
      isArchived: false
      hasIssuesEnabled: true
    ) {
      pageInfo { hasNextPage endCursor }
      nodes { name nameWithOwner owner { login } }
    }
  }
}`

const issueCountsQuery = (count: number) => {
  const indexes = Array.from({ length: count }, (_, index) => index)
  const variables = indexes.map((i) => `$owner${i}: String!, $name${i}: String!`).join(", ")
  const fields = indexes.map((i) =>
    `  r${i}: repository(owner: $owner${i}, name: $name${i}) { issues(states: OPEN, labels: $labels) { totalCount } }`
  ).join("\n")
  return `query($labels: [String!], ${variables}) {\n${fields}\n}`
}

const LISTED = 30
const SEARCH_PAGE = 100
const SEARCH_PAGES = 10

const repoPath = (projectPath: string) => `/repos/${projectPath.split("/").map(encodeURIComponent).join("/")}`

const issuePath = (projectPath: string, iid: number) => `${repoPath(projectPath)}/issues/${iid}`

const referenceOf = (htmlUrl: string, fallback: string) => {
  const match = URL.parse(htmlUrl)?.pathname.match(/^\/([^/]+\/[^/]+)\/issues\/(\d+)/)
  return match ? `${match[1]}#${match[2]}` : fallback
}

export const layer = Layer.effect(
  IssueTracker,
  Effect.gen(function*() {
    const urls = apiUrls(
      yield* Config.String("GITHUB_URL").pipe(Config.withDefault("https://github.com")),
      yield* Config.String("GITHUB_API_URL").pipe(Config.option, Effect.map(Option.filter((url) => url !== "")))
    )
    const token = yield* Config.Redacted("GITHUB_TOKEN").pipe(
      Config.option,
      Effect.map(Option.filter((t) => Redacted.value(t) !== ""))
    )
    const labels = yield* LabelsConfig
    const checkout = yield* makeCheckout
    const client = yield* HttpClient.HttpClient

    const notConfigured = new IssueTrackerError({ message: "GITHUB_TOKEN is not set. Add it to .env and restart." })

    const execute = (
      request: HttpClientRequest.HttpClientRequest
    ): Effect.Effect<HttpClientResponse.HttpClientResponse, IssueTrackerError> =>
      Option.match(token, {
        onNone: () => Effect.fail(notConfigured),
        onSome: (t) =>
          client.execute(request.pipe(
            HttpClientRequest.bearerToken(Redacted.value(t)),
            HttpClientRequest.setHeader("Accept", "application/vnd.github+json"),
            HttpClientRequest.setHeader("X-GitHub-Api-Version", "2022-11-28")
          )).pipe(
            Effect.mapError((error) => new IssueTrackerError({ message: `Can't reach GitHub: ${error.message}` }))
          )
      })

    const refused = (response: HttpClientResponse.HttpClientResponse) =>
      response.text.pipe(
        Effect.orElseSucceed(() => ""),
        Effect.flatMap((body) =>
          Effect.fail(new IssueTrackerError({ message: `GitHub answered ${response.status}: ${body.slice(0, 300)}` }))
        )
      )

    const accepted = (response: HttpClientResponse.HttpClientResponse) =>
      response.status < 400 ? Effect.succeed(response) : refused(response)

    const decoded = <A>(schema: Schema.ConstraintDecoder<A>) => (response: HttpClientResponse.HttpClientResponse) =>
      HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError((error) =>
          new IssueTrackerError({ message: `GitHub sent something unexpected: ${error.message}` })
        )
      )

    const get = <A>(schema: Schema.ConstraintDecoder<A>, url: string, urlParams?: Record<string, string>) =>
      execute(HttpClientRequest.get(`${urls.rest}${url}`, urlParams ? { urlParams } : undefined)).pipe(
        Effect.flatMap(accepted),
        Effect.flatMap(decoded(schema))
      )

    const send = (method: "PATCH" | "POST" | "DELETE", url: string, body?: unknown) => {
      const request = HttpClientRequest.make(method)(`${urls.rest}${url}`)
      return execute(body === undefined ? request : HttpClientRequest.bodyJsonUnsafe(request, body))
    }

    const graphql = <
      A extends { readonly data?: unknown; readonly errors?: ReadonlyArray<{ message: string }> | null }
    >(
      schema: Schema.ConstraintDecoder<A>,
      query: string,
      variables: Record<string, unknown>
    ) =>
      execute(HttpClientRequest.post(urls.graphql).pipe(HttpClientRequest.bodyJsonUnsafe({ query, variables }))).pipe(
        Effect.flatMap(accepted),
        Effect.flatMap(decoded(schema)),
        Effect.flatMap((result) =>
          result.data === undefined || result.data === null
            ? Effect.fail(
              new IssueTrackerError({
                message: `GitHub answered: ${result.errors?.[0]?.message ?? "no data"}`
              })
            )
            : Effect.succeed(result.data as NonNullable<A["data"]>)
        )
      )

    const repository = (projectPath: string): Effect.Effect<string, IssueTrackerError> =>
      isRepository(projectPath)
        ? Effect.succeed(projectPath)
        : Effect.fail(new IssueTrackerError({ message: `${projectPath} is not a GitHub repository (owner/repo).` }))

    const listRepositories = Effect.fnUntraced(function*(search: string) {
      const wanted = search.trim().toLowerCase()
      const found: Array<{ readonly name: string; readonly nameWithOwner: string; readonly owner: string }> = []
      let after: string | null = null
      for (let page = 0; page < (wanted === "" ? 1 : SEARCH_PAGES) && found.length < LISTED; page++) {
        const { viewer }: RepositoryPageData = yield* graphql(RepositoryPage, REPOSITORIES_QUERY, {
          first: wanted === "" ? LISTED : SEARCH_PAGE,
          after
        })
        for (const node of viewer.repositories.nodes) {
          if (node !== null && node.nameWithOwner.toLowerCase().includes(wanted)) {
            found.push({ name: node.name, nameWithOwner: node.nameWithOwner, owner: node.owner.login })
          }
        }
        if (!viewer.repositories.pageInfo.hasNextPage) break
        after = viewer.repositories.pageInfo.endCursor
      }
      return found.slice(0, LISTED)
    })

    const blockedBy = (projectPath: string, issue: typeof GitHubListedIssue.Type) =>
      issue.issue_dependencies_summary?.total_blocked_by === 0
        ? Effect.succeed([])
        : execute(
          HttpClientRequest.get(`${urls.rest}${issuePath(projectPath, issue.number)}/dependencies/blocked_by`, {
            urlParams: { per_page: "100" }
          })
        ).pipe(
          Effect.flatMap((response) =>
            response.status >= 400 ? Effect.succeed([]) : decoded(Schema.Array(GitHubBlocker))(response)
          ),
          Effect.map((blockers) =>
            blockers.filter((b) => b.state === "open").map((b) => ({
              reference: referenceOf(b.html_url, `${projectPath}#${b.number}`),
              title: b.title,
              webUrl: b.html_url
            }))
          )
        )

    return IssueTracker.of({
      provider: "github",
      configured: Option.isSome(token),
      labels,
      fetchIssue: Effect.fn("GitHub.fetchIssue")(function*(reference) {
        const { iid, projectPath } = yield* parseIssueRef(reference)
        const [issue, comments] = yield* Effect.all([
          get(GitHubIssue, issuePath(projectPath, iid)),
          get(Schema.Array(GitHubComment), `${issuePath(projectPath, iid)}/comments`, { per_page: "100" })
        ], { concurrency: 2 })
        if (issue.pull_request !== undefined) {
          return yield* new IssueTrackerError({ message: `${projectPath}#${iid} is a pull request, not an issue.` })
        }
        return {
          provider: "github" as const,
          webUrl: issue.html_url,
          projectPath,
          iid: issue.number,
          title: issue.title,
          description: issue.body ?? "",
          labels: issue.labels.flatMap((label) => {
            const name = typeof label === "string" ? label : label.name
            return typeof name === "string" ? [name] : []
          }),
          author: issue.user?.login ?? "ghost",
          comments: comments.map((c) => ({ author: c.user?.login ?? "ghost", body: c.body ?? "" }))
        }
      }),
      updateIssue: Effect.fn("GitHub.updateIssue")(function*(projectPath, iid, draft) {
        const issue = issuePath(yield* repository(projectPath), iid)
        yield* send("PATCH", issue, { title: draft.title, body: draft.description }).pipe(Effect.flatMap(accepted))
        yield* send("POST", `${issue}/labels`, { labels: [labels.refined] }).pipe(Effect.flatMap(accepted))
        const removed = yield* send("DELETE", `${issue}/labels/${encodeURIComponent(labels.toRefine)}`)
        if (removed.status !== 404) yield* accepted(removed)
      }),
      addNote: (projectPath, iid, body) =>
        repository(projectPath).pipe(
          Effect.flatMap((path) => send("POST", `${issuePath(path, iid)}/comments`, { body })),
          Effect.flatMap(accepted),
          Effect.asVoid
        ),
      listProjects: Effect.fn("GitHub.listProjects")(function*(search) {
        const repositories = yield* listRepositories(search)
        if (repositories.length === 0) return []
        const variables = Object.fromEntries(
          repositories.flatMap((r, i) => [[`owner${i}`, r.owner], [`name${i}`, r.name]])
        )
        const counts = yield* graphql(IssueCounts, issueCountsQuery(repositories.length), {
          labels: [labels.toRefine],
          ...variables
        })
        return repositories.map((r, i) => ({
          path: r.nameWithOwner,
          name: r.name,
          group: r.owner,
          toRefine: counts[`r${i}`]?.issues.totalCount ?? 0
        }))
      }),
      listCandidates: Effect.fn("GitHub.listCandidates")(function*(projectPath) {
        const path = yield* repository(projectPath)
        const issues = yield* get(Schema.Array(GitHubListedIssue), `${repoPath(path)}/issues`, {
          state: "open",
          labels: labels.toRefine,
          sort: "created",
          direction: "asc",
          per_page: "50"
        })
        return yield* Effect.forEach(
          issues.filter((issue) => issue.pull_request === undefined),
          (issue) =>
            Effect.map(blockedBy(path, issue), (blockers) => ({
              iid: issue.number,
              title: issue.title,
              webUrl: issue.html_url,
              blockedBy: blockers
            })),
          { concurrency: 8 }
        )
      }),
      checkoutProject: (projectPath) =>
        Effect.flatMap(repository(projectPath), (path) =>
          checkout({
            projectPath: path,
            directory: `${urls.host}/${path}`,
            remote: `${urls.web}/${path}.git`,
            username: "x-access-token",
            token,
            tokenSetting: "GITHUB_TOKEN"
          }))
    })
  })
)
