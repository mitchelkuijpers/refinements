import { GitLabError } from "./gitlab.ts"

// A small in-memory GitLab for DEMO=1: enough of the REST API for
// the whole flow (projects, labelled issues, blockers, notes, publishing),
// so the app can be tried and checked without a token. Changes last until
// the server restarts.

interface FakeIssue {
  iid: number
  title: string
  description: string
  labels: Array<string>
  state: "opened" | "closed"
  notes: Array<{ body: string; author: { name: string }; system: boolean }>
  blockedBy: Array<number>
  createdAt: string
}

interface FakeProject {
  id: number
  name: string
  path: string
  issues: Array<FakeIssue>
}

const REFINE = process.env.REFINEMENT_LABEL ?? "ready-for-refinement"

let day = 0
const issue = (iid: number, title: string, description: string, extra: Partial<FakeIssue> = {}): FakeIssue => ({
  iid,
  title,
  description,
  labels: [REFINE],
  state: "opened",
  notes: [],
  blockedBy: [],
  createdAt: new Date(Date.UTC(2026, 9, 1 + day++)).toISOString(),
  ...extra
})

const projects: Array<FakeProject> = [
  {
    id: 1,
    name: "customer-portal",
    path: "avisi/solutions/customer-portal",
    issues: [
      issue(22, "Jira credentials per customer", "Store a Jira API token per customer.", { labels: ["backend"] }),
      issue(29, "Export the transcript", "Teams want to download the transcript of a refinement as Markdown."),
      issue(38, "Publish to Jira as well", "Some customers use Jira. Publish the refined ticket there too.", { blockedBy: [22] }),
      issue(41, "Re-record an answer", "Let the team re-record or edit an answer after it was transcribed."),
      issue(45, "Team roles and rights", "Leads should be able to do more than members. Waiting for the customer to say which roles they have.", {
        notes: [{ body: "Asked the customer which roles they use, no answer yet.", author: { name: "Sanne" }, system: false }]
      }),
      issue(50, "Rebuild the portal", "Move the whole portal to the new design system, including every page and the login.")
    ]
  },
  {
    id: 2,
    name: "refinements",
    path: "avisi/tools/refinements",
    issues: [
      issue(12, "Let the team re-record or edit a transcribed answer", "Sometimes Hex mishears a word."),
      issue(14, "Show the issue's images", "Screenshots in the description are not shown."),
      issue(15, "Search in sessions", "Find a session by issue title.")
    ]
  },
  {
    id: 3,
    name: "billing-api",
    path: "avisi/solutions/billing-api",
    issues: [issue(7, "Invoice in English", "Customers abroad want English invoices.")]
  },
  { id: 4, name: "design-system", path: "avisi/frontend/design-system", issues: [] }
]

const projectView = (p: FakeProject) => ({
  id: p.id,
  name: p.name,
  path_with_namespace: p.path,
  namespace: { full_path: p.path.split("/").slice(0, -1).join("/") }
})

const issueView = (p: FakeProject, i: FakeIssue) => ({
  iid: i.iid,
  title: i.title,
  description: i.description,
  labels: i.labels,
  state: i.state,
  project_id: p.id,
  web_url: `https://gitlab.example/${p.path}/-/issues/${i.iid}`,
  author: { name: "Mitchel" },
  references: { full: `${p.path}#${i.iid}` }
})

const labelled = (search: URLSearchParams) => (i: FakeIssue) =>
  (search.get("state") !== "opened" || i.state === "opened") &&
  (search.get("labels") === null || i.labels.includes(search.get("labels")!))

const findIssue = (p: FakeProject, iid: string) => {
  const found = p.issues.find((i) => i.iid === Number(iid))
  if (!found) throw new GitLabError(`GitLab answered 404: issue ${iid} not found`)
  return found
}

export const answer = (pathname: string, init: RequestInit): unknown => {
  const url = new URL(pathname, "http://fake")
  const method = init.method ?? "GET"
  const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, string> : {}
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent)

  if (parts[0] === "projects" && parts.length === 1) {
    const search = (url.searchParams.get("search") ?? "").toLowerCase()
    return projects.filter((p) => p.path.toLowerCase().includes(search)).map(projectView)
  }
  if (parts[0] === "issues") {
    return projects.flatMap((p) => p.issues.filter(labelled(url.searchParams)).map((i) => issueView(p, i)))
  }
  const project = projects.find((p) => p.path === parts[1])
  if (parts[0] !== "projects" || !project) throw new GitLabError(`GitLab answered 404: no fake for ${method} ${url.pathname}`)

  if (parts[2] === "issues" && parts.length === 3) {
    return project.issues.filter(labelled(url.searchParams)).map((i) => issueView(project, i))
  }
  const found = findIssue(project, parts[3]!)
  if (parts.length === 4 && method === "PUT") {
    found.title = body.title ?? found.title
    found.description = body.description ?? found.description
    found.labels = [...found.labels.filter((l) => l !== body.remove_labels), ...(body.add_labels ? [body.add_labels] : [])]
    return issueView(project, found)
  }
  if (parts.length === 4) return issueView(project, found)
  if (parts[4] === "notes" && method === "POST") {
    found.notes.push({ body: body.body ?? "", author: { name: "Refinements" }, system: false })
    return {}
  }
  if (parts[4] === "notes") return found.notes
  if (parts[4] === "links") {
    return found.blockedBy.map((iid) => ({
      ...issueView(project, findIssue(project, String(iid))),
      link_type: "is_blocked_by"
    }))
  }
  throw new GitLabError(`GitLab answered 404: no fake for ${method} ${url.pathname}`)
}
