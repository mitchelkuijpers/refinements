import { randomUUID } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { parseArgs } from "node:util"

export interface FakeBiscottiOptions {
  readonly port?: number
  readonly transcribeSeconds?: number
  readonly autoStopSeconds?: number
  readonly sse?: boolean
  readonly onboarding?: boolean
  readonly talkForTitle?: (title: string) => ReadonlyArray<Line>
}

export type StopMode = "talk" | "silent" | "fail"

interface Meeting {
  readonly id: string
  readonly title: string
  readonly createdAt: number
  durationSeconds?: number
  transcript?: { readonly id: string; readonly readyAt: number; readonly lines: ReadonlyArray<Line> }
}

export interface Line {
  readonly speaker: number
  readonly name?: string
  readonly at: number
  readonly text: string
}

const TALK: ReadonlyArray<Line> = [
  {
    speaker: 0,
    name: "Sanne",
    at: 4,
    text: "Support keeps asking for this, so let's keep the first version small."
  },
  { speaker: 1, at: 11, text: "Agreed. Is it for every customer, or only the ones on the new plan?" },
  { speaker: 0, name: "Sanne", at: 19, text: "Only the new plan." },
  { speaker: 0, name: "Sanne", at: 22, text: "The rest can wait until we know it works." },
  { speaker: 2, name: "Daan", at: 31, text: "Then I'd leave the export out of this ticket." }
]

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
const SESSION_ID = "fake-session"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

class RpcError extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

const isoSeconds = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z")

const clock = (seconds: number) => {
  const whole = Math.floor(seconds)
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60]
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`
}

const label = (line: Line) => line.name ?? `Speaker ${line.speaker}`

const render = (lines: ReadonlyArray<Line>) => {
  const turns: Array<{ speaker: number; head: string; text: string }> = []
  for (const line of lines) {
    const last = turns.at(-1)
    if (last && last.speaker === line.speaker) last.text += ` ${line.text}`
    else turns.push({ speaker: line.speaker, head: `[${clock(line.at)}] ${label(line)}`, text: line.text })
  }
  return turns.map((turn) => `${turn.head}\n${turn.text}`).join("\n\n")
}

const words = (lines: ReadonlyArray<Line>) => lines.reduce((n, line) => n + line.text.split(/\s+/).length, 0)
const characters = (lines: ReadonlyArray<Line>) => lines.reduce((n, line) => n + line.text.length, 0)

const parseDate = (name: string, value: unknown) => {
  if (value === undefined) return undefined
  if (typeof value !== "string") throw new RpcError(-32602, `'${name}' must be a string.`)
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T00:00:00`).getTime()
  const withZone = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value)
  if (!withZone) throw new RpcError(-32602, `'${name}' must be an ISO-8601 date-time with a time zone.`)
  return new Date(value).getTime()
}

const meetingId = (args: Record<string, unknown>) => {
  const id = args.id
  if (typeof id !== "string" || !UUID.test(id)) throw new RpcError(-32602, "'id' must be a UUID.")
  return id.toUpperCase()
}

export const startFakeBiscotti = async (options: FakeBiscottiOptions = {}) => {
  const transcribeMs = (options.transcribeSeconds ?? 4) * 1000
  const meetings: Array<Meeting> = []
  let recording: Meeting | undefined
  let onboarding = options.onboarding ?? false
  let calendarEvent: string | undefined
  let readsFail = false
  let port = options.port ?? 8516

  const stop = (mode: StopMode = "talk") => {
    const meeting = recording
    if (!meeting) return undefined
    recording = undefined
    meeting.durationSeconds = Math.max(1, Math.round((Date.now() - meeting.createdAt) / 1000))
    if (mode !== "fail") {
      meeting.transcript = {
        id: randomUUID().toUpperCase(),
        readyAt: Date.now() + transcribeMs,
        lines: mode === "silent" ? [] : (options.talkForTitle?.(meeting.title) ?? TALK)
      }
    }
    return meeting.id
  }

  const open = (link: string) => {
    const url = URL.parse(link)
    if (url?.protocol !== "biscotti:" || url.hostname.toLowerCase() !== "record" || onboarding || recording) {
      return undefined
    }
    const title = calendarEvent ?? (url.searchParams.get("title")?.trim() || "Untitled Meeting")
    recording = { id: randomUUID().toUpperCase(), title, createdAt: Date.now() }
    meetings.push(recording)
    if (options.autoStopSeconds !== undefined) {
      const started = recording
      setTimeout(() => recording === started && stop(), options.autoStopSeconds * 1000).unref()
    }
    return recording.id
  }

  const remove = (id?: string) => {
    const index = id === undefined ? meetings.length - 1 : meetings.findIndex((m) => m.id === id.toUpperCase())
    const [gone] = index < 0 ? [] : meetings.splice(index, 1)
    if (gone && gone === recording) recording = undefined
    return gone?.id
  }

  const transcriptOf = (meeting: Meeting) =>
    meeting.transcript && Date.now() >= meeting.transcript.readyAt ? meeting.transcript : undefined

  const success = (payload: Record<string, unknown>) => ({
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload
  })
  const toolError = (text: string) => ({ content: [{ type: "text", text }], isError: true })

  const queryMeetings = (args: Record<string, unknown>) => {
    const after = parseDate("after", args.after)
    const before = parseDate("before", args.before)
    const limit = args.limit ?? 20
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 250) {
      throw new RpcError(-32602, "'limit' must be an integer between 1 and 250.")
    }
    if (args.query !== undefined && typeof args.query !== "string") {
      throw new RpcError(-32602, "'query' must be a string.")
    }
    if (after !== undefined && before !== undefined && after > before) {
      throw new RpcError(-32602, "'after' must not be later than 'before'.")
    }
    const terms = (args.query ?? "").toLowerCase().split(/\s+/).filter((term) => term !== "")
    const results = meetings
      .filter((m) => (after === undefined || m.createdAt >= after) && (before === undefined || m.createdAt <= before))
      .filter((m) => terms.every((term) => m.title.toLowerCase().split(/\W+/).some((word) => word.startsWith(term))))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map((m) => ({
        id: m.id,
        title: m.title,
        date: isoSeconds(m.createdAt),
        ...(terms.length > 0 ? { query_snippet: m.title } : {})
      }))
    return success({ results, results_truncated: results.length === limit })
  }

  const getMeeting = (args: Record<string, unknown>) => {
    const meeting = meetings.find((m) => m.id === meetingId(args))
    if (readsFail) return toolError("Reading the meeting data failed. Try again.")
    if (!meeting) return toolError("No meeting with that id.")
    const transcript = transcriptOf(meeting)
    const speakers = transcript
      ? [...new Map(transcript.lines.map((line) => [line.speaker, line])).values()].map((line) => ({
        id: line.speaker,
        label: `Speaker ${line.speaker}`,
        ...(line.name === undefined ? {} : { name: line.name })
      }))
      : []
    return success({
      id: meeting.id,
      title: meeting.title,
      date: isoSeconds(meeting.createdAt),
      app_url: `biscotti://meeting/${meeting.id}`,
      ...(meeting.durationSeconds === undefined ? {} : { recording_duration_seconds: meeting.durationSeconds }),
      summary: null,
      notes: null,
      audio_files: { present: meeting.durationSeconds !== undefined },
      transcript: transcript
        ? {
          available: true,
          id: transcript.id,
          created_at: isoSeconds(transcript.readyAt),
          segment_count: transcript.lines.length,
          word_count: words(transcript.lines),
          character_count: characters(transcript.lines),
          speaker_count: speakers.length,
          speakers
        }
        : { available: false },
      transcript_version_count: transcript ? 1 : 0
    })
  }

  const getTranscript = (args: Record<string, unknown>) => {
    const meeting = meetings.find((m) => m.id === meetingId(args))
    if (!meeting) return toolError("No meeting with that id.")
    const transcript = transcriptOf(meeting)
    if (!transcript) return toolError("That meeting has no transcript yet.")
    return success({
      id: meeting.id,
      transcript_id: transcript.id,
      word_count: words(transcript.lines),
      character_count: characters(transcript.lines),
      text: render(transcript.lines)
    })
  }

  const tools: Record<string, (args: Record<string, unknown>) => unknown> = {
    biscotti_query_meetings: queryMeetings,
    biscotti_get_meeting: getMeeting,
    biscotti_get_transcript: getTranscript
  }

  const rpc = (method: string, params: Record<string, unknown>) => {
    if (method === "initialize") {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : ""
      return {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "Biscotti", version: "0.0.0-fake" },
        instructions: "A fake Biscotti for checking the refinements app. Nothing here is a real meeting."
      }
    }
    if (method === "ping") return {}
    if (method === "tools/list") {
      return { tools: Object.keys(tools).map((name) => ({ name, inputSchema: { type: "object" } })) }
    }
    if (method === "tools/call") {
      const name = typeof params.name === "string" ? params.name : ""
      const tool = tools[name]
      if (!tool) throw new RpcError(-32601, `Method not found: ${name}`)
      return tool((params.arguments ?? {}) as Record<string, unknown>)
    }
    throw new RpcError(-32601, `Method not found: ${method}`)
  }

  const send = (res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) => {
    const text = body === undefined ? "" : JSON.stringify(body)
    res.writeHead(status, {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      "content-length": Buffer.byteLength(text),
      ...headers
    })
    res.end(text)
  }
  const refuse = (res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}) =>
    send(res, status, { jsonrpc: "2.0", id: null, error: { code: -32600, message } }, headers)

  const mcp = (req: IncomingMessage, res: ServerResponse, raw: string) => {
    if (req.method !== "POST") return refuse(res, 405, "Method Not Allowed", { allow: "POST" })
    let message: { id?: number | string; method?: string; params?: Record<string, unknown> }
    try {
      message = JSON.parse(raw)
    } catch {
      return send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON-RPC message" } })
    }
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]
    if (req.headers.host !== undefined && !hosts.includes(req.headers.host)) {
      return refuse(res, 421, "Misdirected Request: Host header not allowed")
    }
    if (req.headers.origin !== undefined && !hosts.map((host) => `http://${host}`).includes(req.headers.origin)) {
      return refuse(res, 403, "Forbidden: Origin not allowed")
    }
    const accepts = (req.headers.accept ?? "").split(",").map((type) => type.trim())
    if (!accepts.some((type) => type.startsWith("application/json"))) {
      return refuse(res, 406, "Not Acceptable: Client must accept application/json")
    }
    if ((req.headers["content-type"] ?? "").split(";")[0]?.trim() !== "application/json") {
      return refuse(res, 415, "Unsupported Media Type: Content-Type must be application/json")
    }
    const version = req.headers["mcp-protocol-version"]
    if (message.method !== "initialize" && typeof version === "string" && !SUPPORTED_VERSIONS.includes(version)) {
      return refuse(res, 400, `Bad Request: Unsupported protocol version: ${version}`)
    }
    if (options.sse && message.method !== "initialize" && req.headers["mcp-session-id"] !== SESSION_ID) {
      return refuse(res, 400, "Bad Request: Missing or unknown Mcp-Session-Id")
    }
    if (message.id === undefined) return send(res, 202)
    let reply: Record<string, unknown>
    try {
      reply = { jsonrpc: "2.0", id: message.id, result: rpc(message.method ?? "", message.params ?? {}) }
    } catch (error) {
      if (!(error instanceof RpcError)) throw error
      reply = { jsonrpc: "2.0", id: message.id, error: { code: error.code, message: error.message } }
    }
    if (!options.sse) return send(res, 200, reply)
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      ...(message.method === "initialize" ? { "mcp-session-id": SESSION_ID } : {})
    })
    res.write(
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: {} })}\n\n`
    )
    res.end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`)
  }

  const control = (path: string, body: { url?: string; mode?: StopMode; id?: string; on?: boolean }) => {
    if (path === "/fake/open") return { id: open(body.url ?? "") ?? null }
    if (path === "/fake/stop") return { id: stop(body.mode) ?? null }
    if (path === "/fake/delete") return { id: remove(body.id) ?? null }
    if (path === "/fake/onboarding") return { onboarding: (onboarding = body.on ?? true) }
    if (path === "/fake/state") {
      return { recording: recording?.id ?? null, meetings: meetings.map((m) => ({ ...m, transcript: undefined })) }
    }
    return undefined
  }

  const server: Server = createServer((req, res) => {
    const chunks: Array<Buffer> = []
    let size = 0
    req.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size <= 1_048_576) chunks.push(chunk)
    })
    req.on("end", () => {
      const path = (req.url ?? "").split("?")[0] ?? ""
      const raw = Buffer.concat(chunks).toString("utf8")
      if (size > 1_048_576) return send(res, 413, { error: "payload too large" })
      if (path === "/mcp") return mcp(req, res, raw)
      const answer = path.startsWith("/fake/") ? control(path, raw === "" ? {} : JSON.parse(raw)) : undefined
      return answer === undefined ? send(res, 404, { error: "not found" }) : send(res, 200, answer)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", resolve)
  })
  const address = server.address()
  if (address !== null && typeof address === "object") port = address.port

  return {
    port,
    url: `http://127.0.0.1:${port}/mcp`,
    open,
    stop,
    remove,
    setOnboarding: (on: boolean) => (onboarding = on),
    setCalendarEvent: (title: string | undefined) => (calendarEvent = title),
    setReadsFail: (on: boolean) => (readsFail = on),
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

const cli = async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: "string", default: process.env.FAKE_BISCOTTI_PORT ?? "8516" },
      "transcribe-seconds": { type: "string", default: "4" },
      "auto-stop-seconds": { type: "string" },
      sse: { type: "boolean", default: false },
      onboarding: { type: "boolean", default: false },
      silent: { type: "boolean", default: false },
      fail: { type: "boolean", default: false }
    }
  })
  const [command = "serve", argument] = positionals
  const port = Number(values.port)
  if (command === "serve") {
    const fake = await startFakeBiscotti({
      port,
      transcribeSeconds: Number(values["transcribe-seconds"]),
      ...(values["auto-stop-seconds"] === undefined ? {} : { autoStopSeconds: Number(values["auto-stop-seconds"]) }),
      sse: values.sse,
      onboarding: values.onboarding
    })
    console.log(`Fake Biscotti MCP server on ${fake.url}`)
    console.log(`  BISCOTTI_MCP_URL=${fake.url}`)
    console.log(`  BISCOTTI_OPEN="node scripts/fake-biscotti.ts open --port ${fake.port}"`)
    console.log(`  stop the recording with: node scripts/fake-biscotti.ts stop --port ${fake.port} [--silent|--fail]`)
    return
  }
  const body = command === "open"
    ? { url: argument }
    : command === "stop"
    ? { mode: values.silent ? "silent" : values.fail ? "fail" : "talk" }
    : command === "delete"
    ? { id: argument }
    : {}
  const response = await fetch(`http://127.0.0.1:${port}/fake/${command}`, {
    method: "POST",
    body: JSON.stringify(body)
  })
  if (!response.ok) {
    console.error(`Unknown command “${command}”. Use serve, open, stop, delete or state.`)
    process.exit(2)
  }
  console.log(JSON.stringify(await response.json()))
}

if (import.meta.main) {
  await cli().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
