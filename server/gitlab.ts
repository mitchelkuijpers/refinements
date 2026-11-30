import { execFile } from "node:child_process"
import { mkdir, stat } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import type { Issue } from "../src/domain/Session.ts"

const run = promisify(execFile)

const base = () => (process.env.GITLAB_URL ?? "https://gitlab.com").replace(/\/$/, "")
const token = () => process.env.GITLAB_TOKEN ?? ""

export const configured = () => token() !== ""

export class GitLabError extends Error {}

// https://gitlab.com/group/sub/project/-/issues/123 -> group/sub/project, 123
// Also accepts the short form group/project#123.
export const parseIssueRef = (input: string): { projectPath: string; iid: number } => {
  const trimmed = input.trim()
  const short = trimmed.match(/^([\w.-]+(?:\/[\w.-]+)+)#(\d+)$/)
  if (short) return { projectPath: short[1]!, iid: Number(short[2]) }
  try {
    const url = new URL(trimmed)
    const match = url.pathname.match(/^\/(.+?)\/-\/(?:issues|work_items)\/(\d+)/)
    if (match) return { projectPath: match[1]!, iid: Number(match[2]) }
  } catch {
    // fall through
  }
  throw new GitLabError("That doesn't look like a GitLab issue. Paste its URL, or write group/project#123.")
}

const api = async <A>(pathname: string, init: RequestInit = {}): Promise<A> => {
  if (!configured()) throw new GitLabError("GITLAB_TOKEN is not set. Add it to .env and restart.")
  const response = await fetch(`${base()}/api/v4${pathname}`, {
    ...init,
    headers: { "PRIVATE-TOKEN": token(), "Content-Type": "application/json", ...init.headers }
  })
  if (!response.ok) {
    const body = await response.text()
    throw new GitLabError(`GitLab answered ${response.status}: ${body.slice(0, 300)}`)
  }
  return response.json() as Promise<A>
}

const issuePath = (projectPath: string, iid: number) =>
  `/projects/${encodeURIComponent(projectPath)}/issues/${iid}`

interface GitLabIssue {
  readonly iid: number
  readonly title: string
  readonly description: string | null
  readonly labels: ReadonlyArray<string>
  readonly web_url: string
  readonly author: { readonly name: string }
}

interface GitLabNote {
  readonly body: string
  readonly system: boolean
  readonly author: { readonly name: string }
}

export const fetchIssue = async (input: string): Promise<Issue> => {
  const { iid, projectPath } = parseIssueRef(input)
  const [issue, notes] = await Promise.all([
    api<GitLabIssue>(issuePath(projectPath, iid)),
    api<ReadonlyArray<GitLabNote>>(`${issuePath(projectPath, iid)}/notes?sort=asc&per_page=100`)
  ])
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
}

export const updateIssue = (projectPath: string, iid: number, fields: { title: string; description: string }) =>
  api<GitLabIssue>(issuePath(projectPath, iid), { method: "PUT", body: JSON.stringify(fields) })

export const addNote = (projectPath: string, iid: number, body: string) =>
  api<unknown>(`${issuePath(projectPath, iid)}/notes`, { method: "POST", body: JSON.stringify({ body }) })

// With no local checkout given, the agent reads the issue's own project:
// cloned once into .repos/, then fast-forwarded before each session.
export const checkoutProject = async (projectPath: string): Promise<string> => {
  const target = path.resolve(process.env.REPOS_DIR ?? ".repos", projectPath)
  const exists = await stat(path.join(target, ".git")).then(() => true, () => false)
  if (exists) {
    await run("git", ["-C", target, "pull", "--ff-only", "--quiet"]).catch(() => undefined)
    return target
  }
  if (!configured()) throw new GitLabError("GITLAB_TOKEN is needed to clone the project.")
  await mkdir(path.dirname(target), { recursive: true })
  const url = new URL(`${base()}/${projectPath}.git`)
  url.username = "oauth2"
  url.password = token()
  await run("git", ["clone", "--depth", "50", "--quiet", url.toString(), target], { timeout: 300_000 })
  // Don't leave the token in .git/config.
  await run("git", ["-C", target, "remote", "set-url", "origin", `${base()}/${projectPath}.git`])
  return target
}
