import { Effect, Layer } from "effect"
import { GitLabError } from "../src/domain/Api.ts"
import { GitLab, LabelsConfig, parseIssueRef } from "./GitLab.ts"

// A small in-memory GitLab for DEMO=1: example projects, labelled issues,
// blockers, notes and publishing, so the whole flow can be tried and checked
// without a token. Changes last until the server restarts.

interface FakeIssue {
  iid: number
  title: string
  description: string
  labels: Array<string>
  state: "opened" | "closed"
  notes: Array<{ body: string; author: string }>
  blockedBy: Array<number>
}

interface FakeProject {
  readonly id: number
  readonly name: string
  readonly path: string
  readonly issues: Array<FakeIssue>
}

const seed = (toRefine: string): Array<FakeProject> => {
  const issue = (iid: number, title: string, description: string, extra: Partial<FakeIssue> = {}): FakeIssue => ({
    iid,
    title,
    description,
    labels: [toRefine],
    state: "opened",
    notes: [],
    blockedBy: [],
    ...extra
  })
  return [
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
          notes: [{ body: "Asked the customer which roles they use, no answer yet.", author: "Sanne" }]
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
}

const webUrl = (project: FakeProject, iid: number) => `https://gitlab.example/${project.path}/-/issues/${iid}`

export const layer = Layer.effect(
  GitLab,
  Effect.gen(function*() {
    const labels = yield* LabelsConfig
    const projects = seed(labels.toRefine)
    const waiting = (issue: FakeIssue) => issue.state === "opened" && issue.labels.includes(labels.toRefine)

    const findProject = (projectPath: string) => {
      const project = projects.find((p) => p.path === projectPath)
      return project ? Effect.succeed(project) : Effect.fail(new GitLabError({ message: `GitLab answered 404: no project ${projectPath}` }))
    }
    const findIssue = (projectPath: string, iid: number) =>
      Effect.flatMap(findProject(projectPath), (project) => {
        const issue = project.issues.find((i) => i.iid === iid)
        return issue
          ? Effect.succeed({ project, issue })
          : Effect.fail(new GitLabError({ message: `GitLab answered 404: issue ${iid} not found` }))
      })

    return GitLab.of({
      configured: true,
      labels,
      fetchIssue: (reference) =>
        parseIssueRef(reference).pipe(
          Effect.flatMap(({ iid, projectPath }) => findIssue(projectPath, iid)),
          Effect.map(({ issue, project }) => ({
            webUrl: webUrl(project, issue.iid),
            projectPath: project.path,
            iid: issue.iid,
            title: issue.title,
            description: issue.description,
            labels: [...issue.labels],
            author: "Mitchel",
            comments: issue.notes.map((n) => ({ author: n.author, body: n.body }))
          }))
        ),
      updateIssue: (projectPath, iid, draft) =>
        Effect.map(findIssue(projectPath, iid), ({ issue }) => {
          issue.title = draft.title
          issue.description = draft.description
          issue.labels = [...issue.labels.filter((l) => l !== labels.toRefine), labels.refined]
        }),
      addNote: (projectPath, iid, body) =>
        Effect.map(findIssue(projectPath, iid), ({ issue }) => {
          issue.notes.push({ body, author: "Refinements" })
        }),
      listProjects: (search) =>
        Effect.sync(() =>
          projects
            .filter((p) => p.path.toLowerCase().includes(search.trim().toLowerCase()))
            .map((p) => ({
              path: p.path,
              name: p.name,
              group: p.path.split("/").slice(0, -1).join("/"),
              toRefine: p.issues.filter(waiting).length
            }))
        ),
      listCandidates: (projectPath) =>
        Effect.map(findProject(projectPath), (project) =>
          project.issues.filter(waiting).map((issue) => ({
            iid: issue.iid,
            title: issue.title,
            webUrl: webUrl(project, issue.iid),
            blockedBy: project.issues
              .filter((b) => issue.blockedBy.includes(b.iid) && b.state === "opened")
              .map((b) => ({ reference: `${project.path}#${b.iid}`, title: b.title, webUrl: webUrl(project, b.iid) }))
          }))
        ),
      // The fake projects have no code: let Claude read this app instead.
      checkoutProject: () => Effect.sync(() => process.cwd())
    })
  })
)
