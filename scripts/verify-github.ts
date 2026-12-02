import { NodeServices } from "@effect/platform-node"
import { ConfigProvider, Effect, Option } from "effect"
import { FetchHttpClient } from "effect/http"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { apiUrls, parseIssueRef } from "../server/GitHub.ts"
import { IssueTracker, ProviderConfig } from "../server/IssueTracker.ts"
import type { IssueTrackerError } from "../src/domain/Api.ts"

interface Received {
  readonly method: string
  readonly path: string
  readonly headers: Record<string, string | ReadonlyArray<string> | undefined>
  readonly body: any
}

interface Answer {
  readonly status?: number
  readonly body?: unknown
  readonly location?: string
}

const received: Array<Received> = []
let answer: (request: Received) => Answer = () => ({ status: 404, body: { message: "Not Found" } })

const server = createServer((req, res) => {
  const chunks: Array<Buffer> = []
  req.on("data", (chunk: Buffer) => chunks.push(chunk))
  req.on("end", () => {
    const text = Buffer.concat(chunks).toString()
    const request: Received = {
      method: req.method ?? "",
      path: req.url ?? "",
      headers: req.headers,
      body: text === "" ? null : JSON.parse(text)
    }
    received.push(request)
    const { body, location, status = 200 } = answer(request)
    res.writeHead(status, { "content-type": "application/json", ...(location === undefined ? {} : { location }) })
    res.end(body === undefined ? "" : JSON.stringify(body))
  })
})
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
const stub = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const checks: Array<string> = []
const check = async (name: string, run: () => Promise<void>) => {
  received.length = 0
  await run()
  checks.push(name)
}

const calls = () => received.map((r) => `${r.method} ${r.path}`)

const settings = (values: Record<string, string>) => ConfigProvider.layer(ConfigProvider.fromUnknown(values))

const withTracker = <A>(use: (tracker: IssueTracker["Service"]) => Effect.Effect<A, IssueTrackerError>) =>
  Effect.runPromise(
    Effect.gen(function*() {
      return yield* use(yield* IssueTracker)
    }).pipe(
      Effect.provide(IssueTracker.layer),
      Effect.provide([FetchHttpClient.layer, NodeServices.layer]),
      Effect.provide(settings({
        ISSUE_TRACKER: "github",
        GITHUB_TOKEN: "stub-token",
        GITHUB_API_URL: stub,
        REFINEMENT_LABEL: "to refine",
        REFINED_LABEL: "refined"
      }))
    )
  )

const message = (effect: Effect.Effect<unknown, IssueTrackerError>) =>
  Effect.match(effect, { onFailure: (error) => error.message, onSuccess: () => "no failure" })

const refused = (use: (tracker: IssueTracker["Service"]) => Effect.Effect<unknown, IssueTrackerError>) =>
  withTracker((tracker) => message(use(tracker)))

const issue = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  title: `Issue ${number}`,
  body: `Body ${number}`,
  state: "open",
  html_url: `https://github.com/acme/app/issues/${number}`,
  user: { login: "octocat" },
  labels: [{ name: "to refine" }, "plain"],
  ...extra
})

const comment = (id: number, createdAt: string) => ({
  created_at: createdAt,
  html_url: `https://github.com/acme/app/issues/12#issuecomment-${id}`
})

try {
  await check("provider selection", async () => {
    const provider = (values: Record<string, string>) =>
      Effect.runPromise(ProviderConfig.parse(ConfigProvider.fromUnknown(values)))
    assert.equal(await provider({}), "gitlab")
    assert.equal(await provider({ GITLAB_TOKEN: "a" }), "gitlab")
    assert.equal(await provider({ GITHUB_TOKEN: "b" }), "github")
    assert.equal(await provider({ GITLAB_TOKEN: "a", GITHUB_TOKEN: "b" }), "gitlab")
    assert.equal(await provider({ GITLAB_TOKEN: "", GITHUB_TOKEN: "b" }), "github")
    assert.equal(await provider({ ISSUE_TRACKER: "github", GITLAB_TOKEN: "a" }), "github")
    assert.equal(await provider({ ISSUE_TRACKER: "gitlab", GITHUB_TOKEN: "b" }), "gitlab")
    assert.equal(await provider({ ISSUE_TRACKER: "", GITHUB_TOKEN: "b" }), "github")
    await assert.rejects(provider({ ISSUE_TRACKER: "jira" }))
  })

  await check("issue references", async () => {
    const parse = (input: string) => Effect.runPromise(parseIssueRef(input))
    assert.deepEqual(await parse("acme/app#12"), { projectPath: "acme/app", iid: 12 })
    assert.deepEqual(await parse(" https://github.com/acme/my.app/issues/7 "), { projectPath: "acme/my.app", iid: 7 })
    assert.deepEqual(await parse("https://github.example.com/acme/app/issues/7#issuecomment-1"), {
      projectPath: "acme/app",
      iid: 7
    })
    for (
      const wrong of [
        "acme#12",
        "acme/group/app#12",
        "acme/..#12",
        "https://github.com/acme/app/pull/7",
        "https://gitlab.com/acme/app/-/issues/7",
        "nonsense"
      ]
    ) {
      assert.match(await Effect.runPromise(message(parseIssueRef(wrong))), /doesn't look like a GitHub issue/)
    }
  })

  await check("api urls", async () => {
    const urls = (web: string, api?: string) => apiUrls(web, Option.fromNullishOr(api))
    assert.deepEqual(urls("https://github.com/"), {
      web: "https://github.com",
      host: "github.com",
      rest: "https://api.github.com",
      graphql: "https://api.github.com/graphql"
    })
    assert.equal(urls("https://github.acme.dev").rest, "https://github.acme.dev/api/v3")
    assert.equal(urls("https://github.acme.dev").graphql, "https://github.acme.dev/api/graphql")
    assert.equal(urls("https://acme.ghe.com").rest, "https://api.acme.ghe.com")
    assert.equal(urls("https://acme.ghe.com").graphql, "https://api.acme.ghe.com/graphql")
    assert.equal(urls("https://github.com", `${stub}/`).rest, stub)
    assert.equal(urls("https://github.com", stub).graphql, `${stub}/graphql`)
  })

  await check("fetch an issue with its comments", async () => {
    answer = ({ path }) =>
      path === "/repos/acme/app/issues/12"
        ? { body: issue(12, { body: null, user: null }) }
        : path === "/repos/acme/app/issues/12/comments?per_page=100"
        ? {
          body: [
            { ...comment(101, "2026-11-18T14:05:00Z"), body: "First", user: { login: "hubot" } },
            { ...comment(102, "2026-11-20T10:12:00Z"), body: null, user: null }
          ]
        }
        : { status: 404, body: { message: "Not Found" } }
    const fetched = await withTracker((tracker) => tracker.fetchIssue("acme/app#12"))
    assert.deepEqual(fetched, {
      provider: "github",
      webUrl: "https://github.com/acme/app/issues/12",
      projectPath: "acme/app",
      iid: 12,
      title: "Issue 12",
      description: "",
      labels: ["to refine", "plain"],
      author: "ghost",
      comments: [
        {
          author: "hubot",
          body: "First",
          at: "2026-11-18T14:05:00Z",
          url: "https://github.com/acme/app/issues/12#issuecomment-101"
        },
        {
          author: "ghost",
          body: "",
          at: "2026-11-20T10:12:00Z",
          url: "https://github.com/acme/app/issues/12#issuecomment-102"
        }
      ]
    })
    assert.deepEqual(calls(), [
      "GET /repos/acme/app/issues/12",
      "GET /repos/acme/app/issues/12/comments?per_page=100"
    ])
    for (const request of received) {
      assert.equal(request.headers.authorization, "Bearer stub-token")
      assert.equal(request.headers["x-github-api-version"], "2022-11-28")
      assert.equal(request.headers.accept, "application/vnd.github+json")
      assert.equal(request.headers["user-agent"], "refinements")
    }
  })

  await check("a pull request is not an issue", async () => {
    answer = () => ({ body: issue(9, { pull_request: {}, html_url: "https://github.com/acme/app/pull/9" }) })
    const reason = await refused((tracker) => tracker.fetchIssue("acme/app#9"))
    assert.equal(reason, "acme/app#9 is a pull request, not an issue.")
    assert.deepEqual(calls(), ["GET /repos/acme/app/issues/9"])
  })

  const moved = ({ method, path }: Received): Answer =>
    path.startsWith("/repos/acme/old/issues/5")
      ? {
        status: method === "GET" ? 301 : 500,
        location: path.replace("/repos/acme/old/issues/5", "/repositories/9/issues/12")
      }
      : path === "/repositories/9/issues/12"
      ? { body: issue(12, { html_url: "https://github.com/Acme/New/issues/12" }) }
      : path === "/repos/Acme/New/issues/12/comments?per_page=100"
      ? { body: [{ ...comment(103, "2026-11-21T08:00:00Z"), body: "Moved", user: { login: "hubot" } }] }
      : path.startsWith("/repos/Acme/New/issues/12")
      ? { status: method === "POST" ? 201 : 200, body: {} }
      : { status: 404, body: { message: "Not Found" } }

  await check("an issue that moved is read where it lives now", async () => {
    answer = moved
    const fetched = await withTracker((tracker) => tracker.fetchIssue("acme/old#5"))
    assert.equal(fetched.projectPath, "Acme/New")
    assert.equal(fetched.iid, 12)
    assert.equal(fetched.webUrl, "https://github.com/Acme/New/issues/12")
    assert.deepEqual(fetched.comments.map(({ author, body }) => ({ author, body })), [{
      author: "hubot",
      body: "Moved"
    }])
  })

  await check("an issue that moved is written where it lives now", async () => {
    answer = moved
    await withTracker((tracker) =>
      Effect.andThen(
        tracker.updateIssue("acme/old", 5, { title: "T", description: "D" }),
        tracker.addNote("acme/old", 5, "## Transcript")
      )
    )
    assert.deepEqual(calls().filter((call) => !call.startsWith("GET ")), [
      "PATCH /repos/Acme/New/issues/12",
      "POST /repos/Acme/New/issues/12/comments"
    ])
  })

  await check("errors carry the status", async () => {
    answer = () => ({ status: 404, body: { message: "Not Found" } })
    const reason = await refused((tracker) => tracker.fetchIssue("acme/app#1"))
    assert.match(reason, /^GitHub answered 404: .*Not Found/)
  })

  await check("update the issue and swap the labels in one write", async () => {
    answer = ({ method }) => ({
      body: method === "GET" ? issue(12, { labels: [{ name: "To Refine" }, "plain", { name: "refined" }] }) : {}
    })
    await withTracker((tracker) => tracker.updateIssue("acme/app", 12, { title: "New title", description: "New body" }))
    assert.deepEqual(calls(), ["GET /repos/acme/app/issues/12", "PATCH /repos/acme/app/issues/12"])
    assert.deepEqual(received[1]!.body, { title: "New title", body: "New body", labels: ["plain", "refined"] })
    assert.equal(received[1]!.headers.authorization, "Bearer stub-token")
  })

  await check("a refused update is reported", async () => {
    answer = ({ method }) =>
      method === "GET" ? { body: issue(12) } : { status: 403, body: { message: "Resource not accessible" } }
    const reason = await refused((tracker) => tracker.updateIssue("acme/app", 12, { title: "T", description: "D" }))
    assert.match(reason, /^GitHub answered 403/)
    assert.deepEqual(calls(), ["GET /repos/acme/app/issues/12", "PATCH /repos/acme/app/issues/12"])
  })

  await check("add a comment", async () => {
    answer = ({ method }) => (method === "GET" ? { body: issue(12) } : { status: 201, body: {} })
    await withTracker((tracker) => tracker.addNote("acme/app", 12, "## Transcript"))
    assert.deepEqual(calls(), ["GET /repos/acme/app/issues/12", "POST /repos/acme/app/issues/12/comments"])
    assert.deepEqual(received[1]!.body, { body: "## Transcript" })
  })

  await check("nothing is sent for something that is not a repository", async () => {
    const reason = await refused((tracker) => tracker.addNote("../app", 1, "x"))
    assert.match(reason, /is not a GitHub repository/)
    assert.deepEqual(calls(), [])
  })

  const repositories = (names: ReadonlyArray<string>, next: string | null) => ({
    data: {
      viewer: {
        repositories: {
          pageInfo: { hasNextPage: next !== null, endCursor: next },
          nodes: names.map((name) => ({ name, nameWithOwner: `acme/${name}`, owner: { login: "acme" } }))
        }
      }
    }
  })

  await check("list repositories with their counts", async () => {
    answer = ({ body }) =>
      body.query.includes("viewer")
        ? { body: { ...repositories(["app", "api"], "cursor"), errors: [{ message: "partial" }] } }
        : { body: { data: { r0: { issues: { totalCount: 4 } }, r1: null } } }
    const listed = await withTracker((tracker) => tracker.listProjects(""))
    assert.deepEqual(listed, [
      { path: "acme/app", name: "app", group: "acme", toRefine: 4 },
      { path: "acme/api", name: "api", group: "acme", toRefine: 0 }
    ])
    assert.deepEqual(calls(), ["POST /graphql", "POST /graphql"])
    assert.deepEqual(received[0]!.body.variables, { first: 30, after: null })
    assert.match(received[0]!.body.query, /orderBy: \{ field: PUSHED_AT, direction: DESC \}/)
    assert.match(received[1]!.body.query, /r1: repository\(owner: \$owner1, name: \$name1\)/)
    assert.deepEqual(received[1]!.body.variables, {
      labels: ["to refine"],
      owner0: "acme",
      name0: "app",
      owner1: "acme",
      name1: "api"
    })
  })

  await check("search pages through the repositories", async () => {
    answer = ({ body }) =>
      !body.query.includes("viewer")
        ? { body: { data: { r0: { issues: { totalCount: 2 } } } } }
        : body.variables.after === null
        ? { body: repositories(["app", "api"], "page-2") }
        : { body: repositories(["Portal", "docs"], null) }
    const listed = await withTracker((tracker) => tracker.listProjects(" port "))
    assert.deepEqual(listed, [{ path: "acme/Portal", name: "Portal", group: "acme", toRefine: 2 }])
    assert.deepEqual(received.map((r) => r.body.variables.after), [null, "page-2", undefined])
    assert.equal(received[0]!.body.variables.first, 100)
  })

  await check("no repositories means no count query", async () => {
    answer = () => ({ body: repositories([], null) })
    assert.deepEqual(await withTracker((tracker) => tracker.listProjects("")), [])
    assert.equal(calls().length, 1)
  })

  await check("a GraphQL error is reported", async () => {
    answer = () => ({ body: { errors: [{ message: "Bad credentials" }] } })
    const reason = await refused((tracker) => tracker.listProjects(""))
    assert.equal(reason, "GitHub answered: Bad credentials")
  })

  await check("list candidates without pull requests, with open blockers", async () => {
    answer = ({ path }) =>
      path.startsWith("/repos/acme/app/issues?")
        ? {
          body: [
            issue(1, { issue_dependencies_summary: { total_blocked_by: 0, blocked_by: 0 } }),
            issue(2, { pull_request: { url: "x" } }),
            issue(3, { issue_dependencies_summary: { total_blocked_by: 2, blocked_by: 1 } }),
            issue(4),
            issue(5)
          ]
        }
        : path === "/repos/acme/app/issues/3/dependencies/blocked_by?per_page=100"
        ? {
          body: [
            issue(7, { html_url: "https://github.com/acme/other/issues/7" }),
            issue(8, { state: "closed" })
          ]
        }
        : path === "/repos/acme/app/issues/4/dependencies/blocked_by?per_page=100"
        ? { body: [] }
        : { status: 404, body: { message: "Not Found" } }
    const candidates = await withTracker((tracker) => tracker.listCandidates("acme/app"))
    assert.deepEqual(candidates.map((c) => [c.iid, c.blockedBy.map((b) => b.reference)]), [
      [1, []],
      [3, ["acme/other#7"]],
      [4, []],
      [5, []]
    ])
    assert.deepEqual(candidates[1]!.blockedBy[0], {
      reference: "acme/other#7",
      title: "Issue 7",
      webUrl: "https://github.com/acme/other/issues/7"
    })
    assert.equal(
      calls()[0],
      "GET /repos/acme/app/issues?state=open&labels=to+refine&sort=created&direction=asc&per_page=100"
    )
    assert.deepEqual(calls().slice(1).sort(), [
      "GET /repos/acme/app/issues/3/dependencies/blocked_by?per_page=100",
      "GET /repos/acme/app/issues/4/dependencies/blocked_by?per_page=100",
      "GET /repos/acme/app/issues/5/dependencies/blocked_by?per_page=100"
    ])
  })

  console.log(`GitHub against a stub server: ${checks.length} checks passed`)
  for (const name of checks) console.log(`  ✓ ${name}`)
} finally {
  server.close()
}
