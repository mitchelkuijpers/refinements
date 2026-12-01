import { randomUUID } from "node:crypto"
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import type { Session, SessionSummary } from "../src/domain/Session.ts"
import { reference } from "../src/domain/Session.ts"

// Sessions are plain JSON files in ./data/sessions, so a crash in the middle
// of a refinement never loses what the team said.

const dir = path.resolve(process.env.DATA_DIR ?? "data", "sessions")
const cache = new Map<string, Session>()

const file = (id: string) => path.join(dir, `${id}.json`)

export const newId = () => randomUUID().slice(0, 8)

export const save = async (session: Session): Promise<Session> => {
  const next = { ...session, updatedAt: new Date().toISOString() }
  cache.set(next.id, next)
  await mkdir(dir, { recursive: true })
  const tmp = `${file(next.id)}.tmp`
  await writeFile(tmp, JSON.stringify(next, null, 2))
  await rename(tmp, file(next.id))
  return next
}

export const load = async (id: string): Promise<Session | undefined> => {
  if (!/^[\w-]+$/.test(id)) return undefined
  const cached = cache.get(id)
  if (cached) return cached
  try {
    const session = JSON.parse(await readFile(file(id), "utf8")) as Session
    // An agent run can't survive a server restart.
    const healed: Session = session.agent.status === "grilling" || session.agent.status === "drafting"
      ? { ...session, agent: { ...session.agent, status: "idle", activity: [] } }
      : session
    cache.set(id, healed)
    return healed
  } catch {
    return undefined
  }
}

// Read-modify-write under a per-session lock, so a transcript arriving while
// the agent is writing questions never overwrites one or the other.
const locks = new Map<string, Promise<unknown>>()
export const update = async (
  id: string,
  f: (session: Session) => Session | Promise<Session>
): Promise<Session> => {
  const previous = locks.get(id) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(async () => {
    const session = await load(id)
    if (!session) throw new NotFound(id)
    return save(await f(session))
  })
  locks.set(id, run)
  return run
}

export class NotFound extends Error {
  constructor(id: string) {
    super(`Session ${id} not found`)
  }
}

// Every session, most recently updated first.
export const all = async (): Promise<ReadonlyArray<Session>> => {
  await mkdir(dir, { recursive: true })
  const names = (await readdir(dir)).filter((name) => name.endsWith(".json"))
  const sessions = (await Promise.all(names.map((name) => load(name.slice(0, -5)))))
    .filter((s): s is Session => s !== undefined)
  return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export const list = async (): Promise<ReadonlyArray<SessionSummary>> =>
  (await all()).map((s) => ({
      id: s.id,
      updatedAt: s.updatedAt,
      title: s.issue.title,
      reference: reference(s.issue),
      questions: s.questions.length,
      answered: s.questions.filter((q) => q.status === "answered").length,
      readiness: s.agent.readiness,
      publishedAt: s.publishedAt
    }))
