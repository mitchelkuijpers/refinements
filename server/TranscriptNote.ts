import { turnsOf } from "../src/domain/Capture.ts"
import {
  type CommentSource,
  type Decision,
  DECISIONS_MARKER,
  decisionsOf,
  replacementOf,
  type Segment,
  type Session,
  shortDate
} from "../src/domain/Session.ts"

const quoted = (segment: Segment) =>
  `> ${
    turnsOf(segment)
      .map((turn) => (turn.speaker === null ? turn.text : `**${turn.speaker}:** ${turn.text}`))
      .join("\n\n")
      .replace(/\n/g, "\n> ")
  }`

export const transcriptNote = (session: Session) => {
  const nl = session.language === "nl"
  const t = (dutch: string, english: string) => (nl ? dutch : english)
  const date = new Date(session.createdAt).toISOString().slice(0, 10)

  const source = (comment: CommentSource) => {
    const label = comment.at ? `${comment.author}, ${shortDate(comment.at, session.language)}` : comment.author
    return comment.url ? `[${label}](${comment.url})` : label
  }

  const accepted = decisionsOf(session).filter((d) => d.status === "accepted")
  const decided = accepted.filter((d) => d.fromComment === null)
  const takenOver = accepted.filter((d) => d.fromComment !== null && replacementOf(session, d) === undefined)
  const number = (d: Decision) => decided.findIndex((other) => other.id === d.id) + 1
  const questionNumber = (d: Decision) => session.questions.findIndex((q) => q.id === d.questionId) + 1

  const decidedLines = decided.map((d, i) => {
    const replacement = replacementOf(session, d)
    if (replacement) {
      const by = number(replacement)
      return `${i + 1}. ~~${d.text}~~ ${
        by > 0 ? t(`Vervangen door ${by}.`, `Replaced by ${by}.`) : t("Vervangen.", "Replaced.")
      }`
    }
    const q = questionNumber(d)
    return `${i + 1}. ${d.text}${q > 0 ? ` _(${t("vraag", "question")} ${q})_` : ""}`
  })
  const takenOverLines = takenOver.map((d) =>
    `- ${d.text}\n  _(${source(d.fromComment!)}, ${t("bevestigd door het team", "confirmed by the team")})_`
  )
  const differsLines = accepted
    .filter((d) => d.differsFrom !== null && replacementOf(session, d) === undefined)
    .map((d) => {
      const n = number(d)
      const note = d.differsFrom!.note || d.text
      return `- ${source(d.differsFrom!.comment)}: ${note}${n > 0 ? ` _(${t("besluit", "decision")} ${n})_` : ""}`
    })

  const section = (
    title: string,
    lines: ReadonlyArray<string>
  ) => (lines.length === 0 ? [] : [`### ${title}`, ...lines, ""])

  const discussion = session.transcript.filter((s) => s.kind === "discussion")
  const revisions = session.transcript.filter((s) => s.kind === "revision")
  const questions = session.questions.map((q, i) => {
    const answers = session.transcript.filter((s) => s.questionId === q.id).map(quoted)
    const status = q.status === "skipped"
      ? t("_overgeslagen_", "_skipped_")
      : answers.join("\n>\n") || t("_geen antwoord_", "_no answer_")
    return `**${i + 1}. ${q.text}**\n\n${status}`
  })

  return [
    accepted.length > 0
      ? `## ${t("Refinement-besluiten", "Refinement decisions")} · ${date}`
      : `## ${t("Refinement-transcript", "Refinement transcript")} · ${date}`,
    DECISIONS_MARKER,
    "",
    ...section(t("Besloten in deze refinement", "Decided in this refinement"), decidedLines),
    ...section(t("Overgenomen uit eerdere reacties", "Taken over from earlier comments"), takenOverLines),
    ...section(t("Wijkt af van eerdere reacties", "Differs from earlier comments"), differsLines),
    `<details><summary>${t("Vragen en antwoorden", "Questions and answers")} (${date})</summary>`,
    "",
    questions.join("\n\n") || "_—_",
    "",
    "</details>",
    "",
    `<details><summary>${t("Vrije discussie", "Open discussion")}</summary>`,
    "",
    discussion.map(quoted).join("\n>\n") || "_—_",
    "",
    "</details>",
    "",
    ...(revisions.length === 0 ? [] : [
      `<details><summary>${t("Gevraagde wijzigingen aan de ticket", "Changes asked for in the ticket")}</summary>`,
      "",
      revisions.map(quoted).join("\n>\n"),
      "",
      "</details>",
      ""
    ]),
    `<sub>${t("Opgesteld met", "Drafted with")} Refinements · Claude</sub>`
  ].join("\n")
}
