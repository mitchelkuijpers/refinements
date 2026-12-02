import { Config, Effect, Layer, Option, Redacted, Schema } from "effect"
import { HttpClientRequest, HttpClientResponse } from "effect/http"
import { IssueTrackerError } from "../src/domain/Api.ts"
import { makeCheckout } from "./Checkout.ts"
import { gitHubLogin, gitNetwork, makeHttpClient } from "./CliLogin.ts"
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
  created_at: Schema.String,
  html_url: Schema.String,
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
const CANDIDATES = 50
const SEARCH_PAGE = 100
const SEARCH_PAGES = 10

const repoPath = (projectPath: string) => `/repos/${projectPath.split("/").map(encodeURIComponent).join("/")}`

const issuePath = (projectPath: string, iid: number) => `${repoPath(projectPath)}/issues/${iid}`

const locate = (htmlUrl: string): IssueRef | null => {
  const match = URL.parse(htmlUrl)?.pathname.match(/^\/([^/]+\/[^/]+)\/issues\/(\d+)/)
  return match && isRepository(match[1]!) ? { projectPath: match[1]!, iid: Number(match[2]) } : null
}

const referenceOf = (htmlUrl: string, fallback: string) => {
  const found = locate(htmlUrl)
  return found ? `${found.projectPath}#${found.iid}` : fallback
}

const labelNames = (issue: typeof GitHubIssue.Type) =>
  issue.labels.flatMap((label) => {
    const name = typeof label === "string" ? label : label.name
    return typeof name === "string" ? [name] : []
  })

export const layer = Layer.effect(
  IssueTracker,
  Effect.gen(function*() {
    const login = yield* gitHubLogin
    const urls = apiUrls(
      login.web,
      yield* Config.String("GITHUB_API_URL").pipe(Config.option, Effect.map(Option.filter((url) => url !== "")))
    )
    const labels = yield* LabelsConfig
    const checkout = yield* makeCheckout
    const git = yield* gitNetwork(login.network)
    const client = yield* makeHttpClient(login.network).pipe(
      Effect.mapError((error) => new IssueTrackerError({ message: `Can't read the CA certificate: ${error.message}` }))
    )

    const missingToken = "No GitHub token: run gh auth login, or set GITHUB_TOKEN in .env, and restart."
    const notConfigured = new IssueTrackerError({ message: missingToken })

    const call = (request: HttpClientRequest.HttpClientRequest, token: Redacted.Redacted) =>
      client.execute(request.pipe(
        HttpClientRequest.bearerToken(Redacted.value(token)),
        HttpClientRequest.setHeader("Accept", "application/vnd.github+json"),
        HttpClientRequest.setHeader("X-GitHub-Api-Version", "2022-11-28")
      )).pipe(
        Effect.mapError((error) => new IssueTrackerError({ message: `Can't reach GitHub: ${error.message}` }))
      )

    const execute = Effect.fnUntraced(function*(
      request: HttpClientRequest.HttpClientRequest
    ): Effect.fn.Return<HttpClientResponse.HttpClientResponse, IssueTrackerError> {
      const token = yield* login.token
      if (Option.isNone(token)) return yield* notConfigured
      const response = yield* call(request, token.value)
      if (response.status !== 401 || !(yield* login.renewToken(token.value))) return response
      const renewed = yield* login.token
      if (Option.isNone(renewed)) return response
      yield* Effect.ignore(response.text)
      return yield* call(request, renewed.value)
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

    const current = Effect.fnUntraced(function*(projectPath: string, iid: number) {
      const issue = yield* get(GitHubIssue, issuePath(yield* repository(projectPath), iid))
      if (issue.pull_request !== undefined) {
        return yield* new IssueTrackerError({ message: `${projectPath}#${iid} is a pull request, not an issue.` })
      }
      const found = locate(issue.html_url)
      if (found === null) {
        return yield* new IssueTrackerError({
          message: `GitHub sent something unexpected: ${issue.html_url} is not an issue.`
        })
      }
      return { issue, path: issuePath(found.projectPath, found.iid), ...found }
    })

    return IssueTracker.of({
      provider: "github",
      host: login.host,
      configured: login.configured,
      labels,
      fetchIssue: Effect.fn("GitHub.fetchIssue")(function*(reference) {
        const asked = yield* parseIssueRef(reference)
        const { iid, issue, path, projectPath } = yield* current(asked.projectPath, asked.iid)
        const comments = yield* get(Schema.Array(GitHubComment), `${path}/comments`, { per_page: "100" })
        return {
          provider: "github" as const,
          webUrl: issue.html_url,
          projectPath,
          iid,
          title: issue.title,
          description: issue.body ?? "",
          labels: labelNames(issue),
          author: issue.user?.login ?? "ghost",
          comments: comments.map((c) => ({
            author: c.user?.login ?? "ghost",
            body: c.body ?? "",
            at: c.created_at,
            url: c.html_url
          }))
        }
      }),
      updateIssue: Effect.fn("GitHub.updateIssue")(function*(projectPath, iid, draft) {
        const { issue, path } = yield* current(projectPath, iid)
        const swapped = [labels.toRefine.toLowerCase(), labels.refined.toLowerCase()]
        const kept = labelNames(issue).filter((name) => !swapped.includes(name.toLowerCase()))
        yield* send("PATCH", path, {
          title: draft.title,
          body: draft.description,
          labels: [...kept, labels.refined]
        }).pipe(Effect.flatMap(accepted))
      }),
      addNote: Effect.fn("GitHub.addNote")(function*(projectPath, iid, body) {
        const { path } = yield* current(projectPath, iid)
        yield* send("POST", `${path}/comments`, { body }).pipe(Effect.flatMap(accepted))
      }),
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
          per_page: "100"
        })
        return yield* Effect.forEach(
          issues.filter((issue) => issue.pull_request === undefined).slice(0, CANDIDATES),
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
        Effect.flatMap(Effect.all([repository(projectPath), login.token]), ([path, token]) =>
          checkout({
            projectPath: path,
            directory: `${urls.host}/${path}`,
            remote: `${urls.web}/${path}.git`,
            username: "x-access-token",
            token,
            missingToken,
            git
          }))
    })
  })
)
