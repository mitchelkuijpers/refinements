import type { IncomingMessage, ServerResponse } from "node:http"
import path from "node:path"
import { type Language, type Question, reference, type Segment, type Session } from "../src/domain/Session.ts"
import * as Agent from "./agent.ts"
import * as GitLab from "./gitlab.ts"
import * as Hex from "./hex.ts"
import * as Store from "./store.ts"

// The JSON API the UI talks to, mounted on Vite's dev server so the whole
// app is one `pnpm dev`. Long agent runs answer at once with the session in
// its "grilling" or "drafting" state; the UI polls until it settles.

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

const readBody = (req: IncomingMessage, limit = 200 * 1024 * 1024) =>
  new Promise<Buffer>((resolve, reject) => {
    const chunks: Array<Buffer> = []
    let size = 0
    req.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) reject(new HttpError(413, "Recording too large"))
      else chunks.push(chunk)
    })
    req.on("end", () => resolve(Buffer.concat(chunks)))
    req.on("error", reject)
  })

const readJson = async <A>(req: IncomingMessage): Promise<A> => {
  const body = await readBody(req, 5 * 1024 * 1024)
  try {
    return JSON.parse(body.toString("utf8") || "{}") as A
  } catch {
    throw new HttpError(400, "Invalid JSON")
  }
}

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status
  res.setHeader("Content-Type", "application/json")
  res.setHeader("Cache-Control", "no-store")
  res.end(JSON.stringify(body))
}

// What the browser sees: the stored session without the agent bookkeeping.
const view = ({ agentCursor: _c, agentSessionId: _s, ...session }: Agent.StoredSession): Session => session

const mustLoad = async (id: string) => {
  const session = await Store.load(id)
  if (!session) throw new HttpError(404, "Session not found")
  return session as Agent.StoredSession
}

const now = () => new Date().toISOString()

let hexStatus: Promise<{ available: boolean; detail: string }> | undefined

const config = async () => {
  hexStatus ??= Hex.check()
  const hex = await hexStatus
  // Re-check next time if it wasn't there: someone may have just started Hex.
  if (!hex.available) hexStatus = undefined
  return {
    gitlabConfigured: GitLab.configured(),
    hexAvailable: hex.available,
    hexDetail: hex.detail,
    defaultRepoPath: process.env.REPO_PATH ?? ""
  }
}

const isToday = (iso: string | null) => iso !== null && new Date(iso).toDateString() === new Date().toDateString()

// The project of the most recent session is the one the team was on.
const projects = async (search: string) => {
  const [found, sessions] = await Promise.all([GitLab.listProjects(search), Store.all()])
  const last = sessions[0]?.issue.projectPath
  return found.map((project) => ({ ...project, lastUsed: project.path === last }))
}

const backlog = async (project: string) => {
  if (project === "") throw new HttpError(400, "Which project?")
  const [candidates, sessions] = await Promise.all([GitLab.listCandidates(project), Store.all()])
  const here = sessions.filter((s) => s.issue.projectPath === project)
  return {
    project,
    label: GitLab.labels().toRefine,
    candidates: candidates.map((c) => ({
      ...c,
      sessionId: here.find((s) => s.issue.iid === c.iid && s.publishedAt === null)?.id ?? null
    })),
    refinedToday: here
      .filter((s) => isToday(s.publishedAt))
      .map((s) => ({ iid: s.issue.iid, title: s.issue.title, sessionId: s.id }))
  }
}

const triage = async (body: { project?: string; language?: Language }) => {
  const project = body.project ?? ""
  const candidates = await GitLab.listCandidates(project)
  if (candidates.length === 0) return { suggestion: "", issues: [] }
  const inputs = await Promise.all(candidates.map(async (c) => ({
    issue: await GitLab.fetchIssue(`${project}#${c.iid}`),
    blockedBy: c.blockedBy.map((b) => b.reference)
  })))
  const result = await Agent.triage(inputs, body.language === "en" ? "en" : "nl")
  // Keep only issues that exist, each once.
  const known = new Set(candidates.map((c) => c.iid))
  const seen = new Set<number>()
  return {
    suggestion: result.suggestion,
    issues: result.issues.filter((i) => known.has(i.iid) && !seen.has(i.iid) && seen.add(i.iid))
  }
}

const createSession = async (body: { issue?: string; repoPath?: string; language?: Language }) => {
  const issue = await GitLab.fetchIssue(body.issue ?? "")
  // Picking an issue that already has an open session continues it.
  const open = (await Store.all()).find((s) => reference(s.issue) === reference(issue) && s.publishedAt === null)
  if (open) return open
  const requested = (body.repoPath ?? "").trim()
  const repoPath = requested !== "" ? path.resolve(requested.replace(/^~(?=$|\/)/, process.env.HOME ?? "~")) : await GitLab.checkoutProject(issue.projectPath)
  const session: Agent.StoredSession = {
    id: Store.newId(),
    createdAt: now(),
    updatedAt: now(),
    issue,
    repoPath,
    language: body.language === "en" ? "en" : "nl",
    transcript: [],
    questions: [],
    agent: { status: "idle", activity: [], error: null, readiness: 0, readinessNote: "" },
    draft: null,
    publishedAt: null
  }
  return Store.save(session)
}

const addSegment = async (
  id: string,
  text: string,
  durationMs: number,
  questionId: string | null
) =>
  Store.update(id, (session) => {
    const segment: Segment = {
      id: Store.newId(),
      at: now(),
      kind: questionId ? "answer" : "discussion",
      questionId,
      text,
      durationMs
    }
    return {
      ...session,
      transcript: [...session.transcript, segment],
      questions: session.questions.map((q) => (q.id === questionId ? { ...q, status: "answered" } : q))
    }
  })

const appendActivity = (id: string) => (line: string) => {
  void Store.update(id, (session) => ({
    ...session,
    agent: { ...session.agent, activity: [...session.agent.activity, line].slice(-8) }
  })).catch(() => undefined)
}

const startAgent = async (id: string, kind: "grilling" | "drafting") => {
  const session = await mustLoad(id)
  if (session.agent.status === "grilling" || session.agent.status === "drafting") return session
  const started = await Store.update(id, (s) => ({
    ...s,
    agent: { ...s.agent, status: kind, activity: [], error: null }
  }))
  void (async () => {
    try {
      const current = (await mustLoad(id))
      if (kind === "grilling") {
        const cursor = current.transcript.length
        const { agentSessionId, output } = await Agent.grill(current, appendActivity(id))
        await Store.update(id, (s) => {
          const round = Math.max(0, ...s.questions.map((q) => q.round)) + 1
          const questions: Array<Question> = output.questions.map((q) => ({
            id: Store.newId(),
            round,
            text: q.question,
            why: q.why,
            codeRefs: q.codeRefs,
            explanation: q.explanation,
            status: "open"
          }))
          return {
            ...s,
            questions: [...s.questions, ...questions],
            agentSessionId,
            agentCursor: cursor,
            agent: { status: "idle", activity: [], error: null, readiness: output.readiness, readinessNote: output.readinessNote }
          } as Agent.StoredSession
        })
      } else {
        const { agentSessionId, output } = await Agent.draft(current, appendActivity(id))
        await Store.update(id, (s) => ({
          ...s,
          draft: output,
          agentSessionId,
          agent: { ...s.agent, status: "idle", activity: [], error: null }
        }) as Agent.StoredSession)
      }
    } catch (error) {
      console.error(`[agent] ${kind} failed`, error)
      await Store.update(id, (s) => ({
        ...s,
        agent: { ...s.agent, status: "failed", activity: [], error: (error as Error).message }
      })).catch(() => undefined)
    }
  })()
  return started
}

// The grill is a conversation: once the team has answered or skipped every
// question of the round, the next round starts without anyone clicking.
const continueGrilling = async (session: Session, questionId: string | null) => {
  const roundDone = questionId !== null && session.questions.length > 0 &&
    session.questions.every((q) => q.status !== "open")
  return roundDone && session.agent.status === "idle" && session.draft === null
    ? startAgent(session.id, "grilling")
    : session
}

const publish = async (id: string) => {
  const session = await mustLoad(id)
  if (!session.draft) throw new HttpError(400, "Draft the refined ticket first.")
  const { iid, projectPath } = session.issue
  await GitLab.updateIssue(projectPath, iid, session.draft)
  await GitLab.addNote(projectPath, iid, Agent.transcriptNote(session))
  return Store.update(id, (s) => ({ ...s, publishedAt: now() }))
}

type Handler = (req: IncomingMessage, params: Array<string>, url: URL) => Promise<unknown>

const routes: Array<[string, RegExp, Handler]> = [
  ["GET", /^\/api\/config$/, () => config()],
  ["GET", /^\/api\/sessions$/, () => Store.list()],
  ["GET", /^\/api\/projects$/, (_req, _params, url) => projects(url.searchParams.get("search") ?? "")],
  ["GET", /^\/api\/backlog$/, (_req, _params, url) => backlog(url.searchParams.get("project") ?? "")],
  ["POST", /^\/api\/triage$/, async (req) => triage(await readJson(req))],
  ["GET", /^\/api\/projects$/, (_req, _params, url) => projects(url.searchParams.get("search") ?? "")],
  ["GET", /^\/api\/backlog$/, (_req, _params, url) => backlog(url.searchParams.get("project") ?? "")],
  ["POST", /^\/api\/triage$/, async (req) => triage(await readJson(req))],
  ["POST", /^\/api\/sessions$/, async (req) => view(await createSession(await readJson(req)) as Agent.StoredSession)],
  ["GET", /^\/api\/sessions\/([\w-]+)$/, async (_req, [id]) => view(await mustLoad(id!))],
  [
    "POST",
    /^\/api\/sessions\/([\w-]+)\/recordings$/,
    async (req, [id], url) => {
      await mustLoad(id!)
      const audio = await readBody(req)
      const text = await Hex.transcribe(audio, String(req.headers["content-type"] ?? "audio/webm"))
      if (text === "") throw new HttpError(422, "Hex didn't hear any speech in that recording.")
      const questionId = url.searchParams.get("question")
      const session = await addSegment(id!, text, Number(url.searchParams.get("ms") ?? 0), questionId)
      return view(await continueGrilling(session, questionId) as Agent.StoredSession)
    }
  ],
  [
    "POST",
    /^\/api\/sessions\/([\w-]+)\/notes$/,
    async (req, [id]) => {
      const body = await readJson<{ text?: string; question?: string | null }>(req)
      const text = (body.text ?? "").trim()
      if (text === "") throw new HttpError(400, "Write something first.")
      const session = await addSegment(id!, text, 0, body.question ?? null)
      return view(await continueGrilling(session, body.question ?? null) as Agent.StoredSession)
    }
  ],
  ["POST", /^\/api\/sessions\/([\w-]+)\/grill$/, async (_req, [id]) => view(await startAgent(id!, "grilling"))],
  ["POST", /^\/api\/sessions\/([\w-]+)\/draft$/, async (_req, [id]) => view(await startAgent(id!, "drafting"))],
  [
    "PUT",
    /^\/api\/sessions\/([\w-]+)\/draft$/,
    async (req, [id]) => {
      const body = await readJson<{ title?: string; description?: string }>(req)
      return view(await Store.update(id!, (s) => ({
        ...s,
        draft: { title: body.title ?? s.draft?.title ?? s.issue.title, description: body.description ?? s.draft?.description ?? "" }
      })) as Agent.StoredSession)
    }
  ],
  [
    "POST",
    /^\/api\/sessions\/([\w-]+)\/questions\/([\w-]+)\/skip$/,
    async (_req, [id, qid]) => {
      const session = await Store.update(id!, (s) => ({
        ...s,
        questions: s.questions.map((q) => (q.id === qid && q.status === "open" ? { ...q, status: "skipped" } : q))
      }))
      return view(await continueGrilling(session, qid!) as Agent.StoredSession)
    }
  ],
  [
    "PUT",
    /^\/api\/sessions\/([\w-]+)\/language$/,
    async (req, [id]) => {
      const { language } = await readJson<{ language?: Language }>(req)
      return view(await Store.update(id!, (s) => ({ ...s, language: language === "en" ? "en" : "nl" })) as Agent.StoredSession)
    }
  ],
  ["POST", /^\/api\/sessions\/([\w-]+)\/publish$/, async (_req, [id]) => view(await publish(id!) as Agent.StoredSession)]
]

export const middleware = async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
  const url = new URL(req.url ?? "/", "http://localhost")
  if (!url.pathname.startsWith("/api/")) return next()
  for (const [method, pattern, handler] of routes) {
    const match = url.pathname.match(pattern)
    if (match && req.method === method) {
      try {
        send(res, 200, await handler(req, match.slice(1), url))
      } catch (error) {
        const status = error instanceof HttpError ? error.status
          : error instanceof Store.NotFound ? 404
          : error instanceof GitLab.GitLabError || error instanceof Hex.HexError ? 502
          : 500
        if (status === 500) console.error(error)
        send(res, status, { _tag: "ApiError", message: (error as Error).message })
      }
      return
    }
  }
  send(res, 404, { _tag: "ApiError", message: `No route for ${req.method} ${url.pathname}` })
}
