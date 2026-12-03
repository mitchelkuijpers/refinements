import { Schema } from "effect"

export const TranscriberEngine = Schema.Literals(["hex", "biscotti"])
export type TranscriberEngine = typeof TranscriberEngine.Type

export const Transcriber = Schema.Struct({
  engine: TranscriberEngine,
  available: Schema.Boolean,
  detail: Schema.String
})
export type Transcriber = typeof Transcriber.Type

export const transcriberName = (engine: TranscriberEngine) => (engine === "biscotti" ? "Biscotti" : "Hex")

export const recordsByItself = (engine: TranscriberEngine) => engine === "biscotti"

export const CaptureStage = Schema.Literals(["starting", "recording", "transcribing", "missing", "unreachable"])
export type CaptureStage = typeof CaptureStage.Type

export const Capture = Schema.Struct({
  id: Schema.String,
  questionId: Schema.NullOr(Schema.String),
  revision: Schema.optionalKey(Schema.Boolean),
  title: Schema.String,
  startedAt: Schema.String,
  meetingId: Schema.NullOr(Schema.String),
  stage: CaptureStage,
  detail: Schema.String
})
export type Capture = typeof Capture.Type

export interface Turn {
  readonly speaker: string | null
  readonly text: string
}

export const turnsToText = (turns: ReadonlyArray<Turn>) =>
  turns.map((turn) => (turn.speaker === null ? turn.text : `${turn.speaker}: ${turn.text}`)).join("\n\n")

export const turnsOf = (segment: { readonly text: string; readonly speakers?: ReadonlyArray<string> }) => {
  const speakers = segment.speakers ?? []
  if (speakers.length === 0) return [{ speaker: null, text: segment.text }] satisfies ReadonlyArray<Turn>
  return segment.text.split(/\n{2,}/).map((paragraph): Turn => {
    const speaker = speakers.find((name) => paragraph.startsWith(`${name}: `))
    return speaker === undefined
      ? { speaker: null, text: paragraph }
      : { speaker, text: paragraph.slice(speaker.length + 2) }
  })
}
