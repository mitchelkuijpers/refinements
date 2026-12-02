import { turnsOf } from "../src/domain/Capture.ts"
import type { Segment, Session } from "../src/domain/Session.ts"

const quoted = (segment: Segment) =>
  `> ${
    turnsOf(segment)
      .map((turn) => (turn.speaker === null ? turn.text : `**${turn.speaker}:** ${turn.text}`))
      .join("\n\n")
      .replace(/\n/g, "\n> ")
  }`

export const transcriptNote = (session: Session) => {
  const nl = session.language === "nl"
  const heading = nl ? "## Refinement-transcript" : "## Refinement transcript"
  const date = new Date(session.createdAt).toISOString().slice(0, 10)
  const discussion = session.transcript.filter((s) => s.kind === "discussion")
  const questions = session.questions.map((q, i) => {
    const answers = session.transcript.filter((s) => s.questionId === q.id).map(quoted)
    const status = q.status === "skipped"
      ? (nl ? "_overgeslagen_" : "_skipped_")
      : answers.join("\n>\n") || (nl ? "_geen antwoord_" : "_no answer_")
    return `**${i + 1}. ${q.text}**\n\n${status}`
  })
  return [
    heading,
    "",
    `<details><summary>${nl ? "Vragen en antwoorden" : "Questions and answers"} (${date})</summary>`,
    "",
    questions.join("\n\n") || "_—_",
    "",
    "</details>",
    "",
    `<details><summary>${nl ? "Vrije discussie" : "Open discussion"}</summary>`,
    "",
    discussion.map(quoted).join("\n>\n") || "_—_",
    "",
    "</details>",
    "",
    `<sub>${nl ? "Opgesteld met" : "Drafted with"} Refinements · Claude</sub>`
  ].join("\n")
}
