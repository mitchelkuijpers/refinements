import { Clock, Config, Context, Effect, Layer, Option, Schema, Stream } from "effect"
import { HttpClient } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { TranscriberError } from "../src/domain/Api.ts"
import type { CaptureStage, Turn } from "../src/domain/Capture.ts"
import type { TranscriberState } from "../src/domain/Setup.ts"
import * as Mcp from "./Mcp.ts"

export interface BiscottiStatus {
  readonly available: boolean
  readonly state: TranscriberState
  readonly detail: string
}

export interface PendingCapture {
  readonly title: string
  readonly startedAt: string
  readonly meetingId: string | null
}

export type CaptureCheck =
  | {
    readonly _tag: "Waiting"
    readonly stage: CaptureStage
    readonly meetingId: string | null
    readonly detail: string
  }
  | {
    readonly _tag: "Ready"
    readonly meetingId: string
    readonly turns: ReadonlyArray<Turn>
    readonly durationMs: number
  }
  | { readonly _tag: "Gone" }

export class Biscotti extends Context.Service<Biscotti, {
  readonly status: Effect.Effect<BiscottiStatus>
  readonly start: (title: string) => Effect.Effect<void, TranscriberError>
  readonly check: (capture: PendingCapture) => Effect.Effect<CaptureCheck>
}>()("refinements/Biscotti") {
  static readonly layer = Layer.effect(
    Biscotti,
    Effect.gen(function*() {
      const client = yield* HttpClient.HttpClient
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const url = yield* Config.String("BISCOTTI_MCP_URL").pipe(Config.withDefault(DEFAULT_MCP_URL))
      const opener = (yield* Config.String("BISCOTTI_OPEN").pipe(Config.withDefault("open"))).trim().split(/\s+/)

      const connect = Mcp.connect(client, url, { name: "refinements", version: "1" })

      const unavailable = (error: Mcp.McpError) =>
        error.reason === "unreachable"
          ? `Biscotti isn't answering at ${url}. Start Biscotti and switch on its MCP server (Settings → General → MCP).`
          : error.reason === "refused"
          ? `Biscotti's MCP server at ${url} refused the request: ${error.message}`
          : `Something answers at ${url}, but not like Biscotti's MCP server. ${error.message}`

      const call = <A>(mcp: Mcp.McpSession, tool: string, args: Record<string, unknown>, schema: Schema.Codec<A>) =>
        Effect.gen(function*() {
          const result = yield* mcp.callTool(tool, args)
          if (result.isError) {
            if (NOT_THERE.test(result.text)) return Option.none<A>()
            return yield* new Mcp.McpError({ reason: "refused", message: result.text.trim() || `${tool} failed.` })
          }
          const payload = result.structured ??
            (yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(result.text).pipe(
              Effect.orElseSucceed(() => undefined)
            ))
          return Option.some(
            yield* Schema.decodeUnknownEffect(schema)(payload).pipe(
              Effect.mapError(() =>
                new Mcp.McpError({ reason: "protocol", message: `${tool} answered in a shape this app doesn't know.` })
              )
            )
          )
        })

      const find = Effect.fnUntraced(function*(mcp: Mcp.McpSession, capture: PendingCapture) {
        const found = yield* call(
          mcp,
          "biscotti_query_meetings",
          { after: capture.startedAt, limit: 50 },
          Meetings
        )
        const started = new Date(capture.startedAt).getTime()
        const since = Option.getOrElse(found, () => ({ results: [] })).results
          .map((meeting) => ({ ...meeting, at: new Date(meeting.date).getTime() }))
          .sort((a, b) => a.at - b.at)
        const ours = since.find((meeting) => meeting.title.trim() === capture.title) ??
          since.find((meeting) => meeting.at - started <= RENAMED_WITHIN_MS)
        return ours?.id ?? null
      })

      const waiting = (stage: CaptureStage, meetingId: string | null, detail = ""): CaptureCheck => ({
        _tag: "Waiting",
        stage,
        meetingId,
        detail
      })

      return Biscotti.of({
        status: connect.pipe(
          Effect.map((mcp): BiscottiStatus => ({
            available: true,
            state: "ready",
            detail: `${mcp.serverName || "MCP server"} ${mcp.serverVersion}`.trim()
          })),
          Effect.catch((error) =>
            Effect.succeed<BiscottiStatus>({ available: false, state: "not-answering", detail: unavailable(error) })
          )
        ),

        start: Effect.fn("Biscotti.start")(function*(title) {
          yield* connect.pipe(Effect.mapError((error) => new TranscriberError({ message: unavailable(error) })))
          const [command = "open", ...args] = opener
          const link = `biscotti://record?title=${encodeURIComponent(title)}`
          const cantOpen = (why: string) =>
            new TranscriberError({ message: `Couldn't open Biscotti with “${opener.join(" ")}”: ${why}` })
          const { code, stderr } = yield* Effect.gen(function*() {
            const handle = yield* spawner.spawn(ChildProcess.make(command, [...args, link]))
            const [stderr, code] = yield* Effect.all([
              handle.stderr.pipe(Stream.decodeText(), Stream.mkString, Effect.orElseSucceed(() => "")),
              handle.exitCode
            ], { concurrency: "unbounded" })
            return { code: Number(code), stderr: stderr.trim() }
          }).pipe(
            Effect.scoped,
            Effect.mapError(() => cantOpen("the command isn't there.")),
            Effect.timeoutOrElse({ duration: "15 seconds", orElse: () => Effect.fail(cantOpen("it didn't return.")) })
          )
          if (code !== 0) return yield* cantOpen(stderr || `it exited with ${code}. Is Biscotti installed?`)
        }),

        check: Effect.fn("Biscotti.check")(
          function*(capture) {
            const mcp = yield* connect
            const meetingId = capture.meetingId ?? (yield* find(mcp, capture))
            if (meetingId === null) {
              const waited = (yield* Clock.currentTimeMillis) - new Date(capture.startedAt).getTime()
              return waited < MISSING_AFTER_MS
                ? waiting("starting", null)
                : waiting(
                  "missing",
                  null,
                  `Biscotti hasn't started a new recording since you pressed record. It may still be in onboarding, lack permission to record, or have been recording something else already.`
                )
            }
            const meeting = yield* call(mcp, "biscotti_get_meeting", { id: meetingId }, Meeting)
            if (Option.isNone(meeting)) return { _tag: "Gone" } satisfies CaptureCheck
            const stopped = meeting.value.recording_duration_seconds !== undefined
            if (!meeting.value.transcript.available) {
              return waiting(stopped ? "transcribing" : "recording", meetingId)
            }
            const transcript = yield* call(mcp, "biscotti_get_transcript", { id: meetingId }, Transcript)
            if (Option.isNone(transcript)) return waiting("transcribing", meetingId)
            return {
              _tag: "Ready",
              meetingId,
              turns: parseTranscript(transcript.value.text),
              durationMs: Math.round((meeting.value.recording_duration_seconds ?? 0) * 1000)
            } satisfies CaptureCheck
          },
          (effect, capture) =>
            Effect.catch(
              effect,
              (error) => Effect.succeed(waiting("unreachable", capture.meetingId, unavailable(error)))
            )
        )
      })
    })
  )
}

export const DEFAULT_MCP_URL = "http://127.0.0.1:8516/mcp"

const MISSING_AFTER_MS = 20_000

const RENAMED_WITHIN_MS = 120_000

const NOT_THERE = /no meeting with that id|no transcript yet/i

const Meetings = Schema.Struct({
  results: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, date: Schema.String }))
})

const Meeting = Schema.Struct({
  recording_duration_seconds: Schema.optionalKey(Schema.Finite),
  transcript: Schema.Struct({ available: Schema.Boolean })
})

const Transcript = Schema.Struct({ text: Schema.String })

const TURN_HEADER = /^\[(?:\d{1,2}:)?\d{1,3}:\d{2}\]\s*(.*)$/

export const parseTranscript = (text: string): ReadonlyArray<Turn> => {
  const turns: Array<{ speaker: string | null; lines: Array<string> }> = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === "") continue
    const header = TURN_HEADER.exec(line)
    const last = turns.at(-1)
    if (header) {
      const speaker = header[1]?.trim() || null
      if (last === undefined || last.speaker !== speaker || speaker === null) turns.push({ speaker, lines: [] })
    } else if (last === undefined) {
      turns.push({ speaker: null, lines: [line] })
    } else {
      last.lines.push(line)
    }
  }
  return turns.filter((turn) => turn.lines.length > 0).map((turn) => ({
    speaker: turn.speaker,
    text: turn.lines.join(" ")
  }))
}
