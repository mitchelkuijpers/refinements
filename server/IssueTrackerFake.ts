import { Effect, Layer } from "effect"
import { IssueTrackerError } from "../src/domain/Api.ts"
import { type Provider, providerName } from "../src/domain/Provider.ts"
import * as GitHub from "./GitHub.ts"
import * as GitLab from "./GitLab.ts"
import { IssueTracker, LabelsConfig, ProviderConfig } from "./IssueTracker.ts"

interface FakeIssue {
  iid: number
  title: string
  description: string
  labels: Array<string>
  state: "opened" | "closed"
  notes: Array<{ id: number; body: string; author: string; at: string }>
  blockedBy: Array<number>
}

interface FakeProject {
  readonly id: number
  readonly name: string
  readonly path: string
  readonly issues: Array<FakeIssue>
}

const seed = (provider: Provider, toRefine: string): Array<FakeProject> => {
  const path = (group: string, name: string) => (provider === "github" ? `avisi/${name}` : `avisi/${group}/${name}`)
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
      path: path("solutions", "customer-portal"),
      issues: [
        issue(22, "Jira credentials per customer", "Store a Jira API token per customer.", { labels: ["backend"] }),
        issue(29, "Export the transcript", "Teams want to download the transcript of a refinement as Markdown."),
        issue(38, "Publish to Jira as well", "Some customers use Jira. Publish the refined ticket there too.", {
          blockedBy: [22]
        }),
        issue(41, "Re-record an answer", "Let the team re-record or edit an answer after it was transcribed."),
        issue(
          45,
          "Team roles and rights",
          "Leads should be able to do more than members. Waiting for the customer to say which roles they have.",
          {
            notes: [{
              id: 451,
              body: "Asked the customer which roles they use, no answer yet.",
              author: "Sanne",
              at: "2026-11-12T09:30:00Z"
            }]
          }
        ),
        issue(
          50,
          "Rebuild the portal",
          "Move the whole portal to the new design system, including every page and the login."
        )
      ]
    },
    {
      id: 2,
      name: "refinements",
      path: path("tools", "refinements"),
      issues: [
        issue(12, "Let the team re-record or edit a transcribed answer", "Sometimes Hex mishears a word.", {
          notes: [
            {
              id: 121,
              body: "Only the person who spoke should be able to change their answer.",
              author: "Jeroen",
              at: "2026-11-18T14:05:00Z"
            },
            {
              id: 122,
              body: "Whatever we do, keep the original transcript for the record.",
              author: "Sanne",
              at: "2026-11-20T10:12:00Z"
            }
          ]
        }),
        issue(14, "Show the issue's images", "Screenshots in the description are not shown."),
        issue(15, "Search in sessions", "Find a session by issue title.")
      ]
    },
    {
      id: 3,
      name: "billing-api",
      path: path("solutions", "billing-api"),
      issues: [issue(7, "Invoice in English", "Customers abroad want English invoices.")]
    },
    { id: 4, name: "design-system", path: path("frontend", "design-system"), issues: [] }
  ]
}

export const layer = Layer.effect(
  IssueTracker,
  Effect.gen(function*() {
    const provider = yield* ProviderConfig
    const labels = yield* LabelsConfig
    const projects = seed(provider, labels.toRefine)
    const name = providerName(provider)
    const parseIssueRef = provider === "github" ? GitHub.parseIssueRef : GitLab.parseIssueRef
    const webUrl = (project: FakeProject, iid: number) =>
      provider === "github"
        ? `https://github.example/${project.path}/issues/${iid}`
        : `https://gitlab.example/${project.path}/-/issues/${iid}`
    const waiting = (issue: FakeIssue) => issue.state === "opened" && issue.labels.includes(labels.toRefine)

    const findProject = (projectPath: string) => {
      const project = projects.find((p) => p.path === projectPath)
      return project
        ? Effect.succeed(project)
        : Effect.fail(new IssueTrackerError({ message: `${name} answered 404: no project ${projectPath}` }))
    }
    const findIssue = (projectPath: string, iid: number) =>
      Effect.flatMap(findProject(projectPath), (project) => {
        const issue = project.issues.find((i) => i.iid === iid)
        return issue
          ? Effect.succeed({ project, issue })
          : Effect.fail(new IssueTrackerError({ message: `${name} answered 404: issue ${iid} not found` }))
      })

    return IssueTracker.of({
      provider,
      host: provider === "github" ? "github.example" : "gitlab.example",
      configured: true,
      labels,
      fetchIssue: (reference) =>
        parseIssueRef(reference).pipe(
          Effect.flatMap(({ iid, projectPath }) => findIssue(projectPath, iid)),
          Effect.map(({ issue, project }) => ({
            provider,
            webUrl: webUrl(project, issue.iid),
            projectPath: project.path,
            iid: issue.iid,
            title: issue.title,
            description: issue.description,
            labels: [...issue.labels],
            author: "Mitchel",
            comments: issue.notes.map((n) => ({
              author: n.author,
              body: n.body,
              at: n.at,
              url: `${webUrl(project, issue.iid)}${provider === "github" ? "#issuecomment-" : "#note_"}${n.id}`
            }))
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
          issue.notes.push({ id: 1000 + issue.notes.length, body, author: "Refinements", at: new Date().toISOString() })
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
          }))),
      checkoutProject: () => Effect.sync(() => process.cwd())
    })
  })
)
