import type { Session } from "../src/domain/Session.ts"

// The comment posted next to the refined description: every question with
// its answers, then the free discussion, so nothing said in the room is lost.
export const transcriptNote = (session: Session) => {
  const nl = session.language === "nl"
  const heading = nl ? "## Refinement-transcript" : "## Refinement transcript"
  const date = new Date(session.createdAt).toISOString().slice(0, 10)
  const discussion = session.transcript.filter((s) => s.kind === "discussion")
  const questions = session.questions.map((q, i) => {
    const answers = session.transcript.filter((s) => s.questionId === q.id).map((s) => `> ${s.text.replace(/\n/g, "\n> ")}`)
    const status = q.status === "skipped" ? (nl ? "_overgeslagen_" : "_skipped_") : answers.join("\n>\n") || (nl ? "_geen antwoord_" : "_no answer_")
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
    discussion.map((s) => `> ${s.text.replace(/\n/g, "\n> ")}`).join("\n>\n") || "_—_",
    "",
    "</details>",
    "",
    `<sub>${nl ? "Opgesteld met" : "Drafted with"} Refinements · Claude</sub>`
  ].join("\n")
}
