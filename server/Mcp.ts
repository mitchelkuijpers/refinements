import { Data, Effect, Option, Schema, Stream } from "effect"
import { type HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http"

export class McpError extends Data.TaggedError("McpError")<{
  readonly reason: "unreachable" | "refused" | "protocol"
  readonly message: string
}> {}

export interface ToolResult {
  readonly isError: boolean
  readonly text: string
  readonly structured: unknown
}

export interface McpSession {
  readonly serverName: string
  readonly serverVersion: string
  readonly callTool: (name: string, args: Record<string, unknown>) => Effect.Effect<ToolResult, McpError>
}

const PROTOCOL_VERSION = "2025-06-18"

const Reply = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.Finite, Schema.String, Schema.Null])),
  result: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Finite, message: Schema.String }))
})
type Reply = typeof Reply.Type

const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(Reply))

const Initialized = Schema.Struct({
  protocolVersion: Schema.String,
  serverInfo: Schema.optionalKey(Schema.Struct({
    name: Schema.optionalKey(Schema.String),
    version: Schema.optionalKey(Schema.String)
  }))
})

const Called = Schema.Struct({
  isError: Schema.optionalKey(Schema.Boolean),
  structuredContent: Schema.optionalKey(Schema.Unknown),
  content: Schema.optionalKey(Schema.Array(Schema.Struct({
    type: Schema.String,
    text: Schema.optionalKey(Schema.String)
  })))
})

const protocol = (message: string) => new McpError({ reason: "protocol", message })

const eventsOf = <E>(body: Stream.Stream<Uint8Array, E>) =>
  body.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.mapAccum(
      (): ReadonlyArray<string> => [],
      (data, line): readonly [ReadonlyArray<string>, ReadonlyArray<string>] => {
        if (line === "") return [[], data.length === 0 ? [] : [data.join("\n")]]
        if (line.startsWith("data:")) return [[...data, line.slice(5).replace(/^ /, "")], []]
        return [data, []]
      },
      { onHalt: (data) => (data.length === 0 ? [] : [data.join("\n")]) }
    )
  )

const replyTo = (response: HttpClientResponse.HttpClientResponse, id: number) => {
  const answersUs = (reply: Reply) => reply.id === id && (reply.result !== undefined || reply.error !== undefined)
  const found = (response.headers["content-type"] ?? "").includes("text/event-stream")
    ? eventsOf(response.stream).pipe(
      Stream.map((event) => Option.filter(decodeReply(event), answersUs)),
      Stream.filter(Option.isSome),
      Stream.runHead,
      Effect.map(Option.flatten)
    )
    : Effect.map(response.text, (text) => Option.filter(decodeReply(text), answersUs))
  return found.pipe(
    Effect.mapError((error) => protocol(`The answer couldn't be read: ${error.message}`)),
    Effect.flatMap(Option.match({
      onNone: () => Effect.fail(protocol("The answer wasn't a JSON-RPC response.")),
      onSome: Effect.succeed
    }))
  )
}

export const connect = Effect.fn("Mcp.connect")(function*(
  client: HttpClient.HttpClient,
  url: string,
  clientInfo: { readonly name: string; readonly version: string }
) {
  let nextId = 0
  let headers: Record<string, string> = {}

  const post = (message: Record<string, unknown>) =>
    client.execute(
      HttpClientRequest.post(url).pipe(
        HttpClientRequest.setHeaders({ accept: "application/json, text/event-stream", ...headers }),
        HttpClientRequest.bodyJsonUnsafe({ jsonrpc: "2.0", ...message })
      )
    ).pipe(
      Effect.mapError((error) => new McpError({ reason: "unreachable", message: error.message }))
    )

  const patiently = Effect.timeoutOrElse({
    duration: "15 seconds",
    orElse: () => Effect.fail(new McpError({ reason: "unreachable", message: "No answer within 15 seconds." }))
  })

  const request = Effect.fnUntraced(
    function*(method: string, params: Record<string, unknown>) {
      const id = ++nextId
      const response = yield* post({ id, method, params })
      if (response.status >= 400) {
        const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""))
        const said = Option.getOrUndefined(decodeReply(body))?.error?.message ?? body.slice(0, 200)
        return yield* new McpError({ reason: "refused", message: `${response.status} ${said}`.trim() })
      }
      const reply = yield* replyTo(response, id)
      if (reply.error !== undefined) return yield* new McpError({ reason: "refused", message: reply.error.message })
      return { result: reply.result, response }
    },
    patiently
  )

  const hello = yield* request("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo })
  const initialized = yield* Schema.decodeUnknownEffect(Initialized)(hello.result).pipe(
    Effect.mapError(() => protocol("The server didn't answer initialize the MCP way."))
  )
  const sessionId = hello.response.headers["mcp-session-id"]
  headers = {
    "mcp-protocol-version": initialized.protocolVersion,
    ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId })
  }
  yield* post({ method: "notifications/initialized" }).pipe(
    Effect.flatMap((response) => Effect.ignore(response.text)),
    patiently
  )

  return {
    serverName: initialized.serverInfo?.name ?? "",
    serverVersion: initialized.serverInfo?.version ?? "",
    callTool: Effect.fn("Mcp.callTool")(function*(name, args) {
      const { result } = yield* request("tools/call", { name, arguments: args })
      const called = yield* Schema.decodeUnknownEffect(Called)(result).pipe(
        Effect.mapError(() => protocol(`${name} didn't answer the MCP way.`))
      )
      return {
        isError: called.isError ?? false,
        text: (called.content ?? []).flatMap((part) => (part.text === undefined ? [] : [part.text])).join("\n"),
        structured: called.structuredContent
      }
    })
  } satisfies McpSession
})
