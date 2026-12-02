import { Effect, Layer } from "effect"
import type { Triage } from "../src/domain/Project.ts"
import { providerName } from "../src/domain/Provider.ts"
import { type Draft, isEarlierRefinement, type Language, liveDecisions, type Session } from "../src/domain/Session.ts"
import { Claude, type GrillOutput, type OnActivity, type TriageInput } from "./Claude.ts"

const pretend = (onActivity: OnActivity, lines: ReadonlyArray<string>) =>
  Effect.forEach(lines, (line) => onActivity(line).pipe(Effect.andThen(Effect.sleep("700 millis"))), { discard: true })

const t = (language: Language, nl: string, en: string) => (language === "nl" ? nl : en)

const EXPLANATION = (language: Language) =>
  `<h3>${t(language, "Wie mag een antwoord aanpassen?", "Who may change an answer?")}</h3>
<div class="cards">
  <div class="card"><h4>${t(language, "Alleen de spreker", "Only the speaker")}</h4><p>${
    t(language, "Simpel, maar niemand anders kan fouten herstellen.", "Simple, but nobody else can fix mistakes.")
  }</p></div>
  <div class="card good"><h4>${t(language, "Iedereen in de sessie", "Anyone in the session")}</h4><p>${
    t(language, "Past bij één laptop in de ruimte.", "Fits one laptop in the room.")
  }</p></div>
</div>
<div class="flow"><span>${t(language, "Opgenomen", "Recorded")}</span><span>${
    t(language, "Uitgeschreven", "Transcribed")
  }</span><span class="good">${t(language, "Aangepast", "Edited")}</span><span>${
    t(language, "Gepubliceerd", "Published")
  }</span></div>`

const grill = (session: Session, onActivity: OnActivity) =>
  Effect.gen(function*() {
    const { language } = session
    const round = Math.max(0, ...session.questions.map((q) => q.round)) + 1
    yield* pretend(onActivity, [
      "Reading README.md",
      "Looking through the files",
      "Searching for “session” in src",
      round === 1 ? "Reading src/pages/sessions/SessionPage.ts" : "Reading server/Refinements.ts"
    ])
    const decision = { comment: null, differsFromComment: null, differsNote: null, replaces: null }
    const fromAnswers = session.questions
      .filter((q) => q.round === round - 1 && q.status === "answered")
      .map((q) => ({
        ...decision,
        decision: session.transcript.filter((s) => s.questionId === q.id).map((s) => s.text).join(" "),
        question: `q:${q.id}`
      }))
    const fromComments = round === 1
      ? session.issue.comments.flatMap((c, i) =>
        isEarlierRefinement(c) ? [] : [{ ...decision, decision: c.body, question: null, comment: i + 1 }]
      )
      : []
    const decisions = [...fromComments, ...fromAnswers]
    const output: GrillOutput = round === 1
      ? {
        decisions,
        readiness: 35,
        readinessNote: t(
          language,
          "Doel is duidelijk, de randgevallen nog niet.",
          "The goal is clear, the edge cases aren't yet."
        ),
        questions: [
          {
            question: t(
              language,
              "Wie gebruikt dit als eerste, en wat doen ze nu in plaats daarvan?",
              "Who uses this first, and what do they do instead today?"
            ),
            why: t(language, "Bepaalt wat de kleinste bruikbare versie is.", "Decides the smallest useful version."),
            codeRefs: [{
              path: "src/pages/sessions/SessionPage.ts",
              line: 230,
              note: t(language, "Hier begint de sessie.", "Where the session starts.")
            }],
            explanation: null
          },
          {
            question: t(
              language,
              "Mag iedereen in de sessie een antwoord aanpassen, of alleen wie het zei?",
              "May anyone in the session change an answer, or only who said it?"
            ),
            why: t(language, "De sessie kent nu geen sprekers.", "The session has no speakers today."),
            codeRefs: [{
              path: "src/domain/Session.ts",
              line: 45,
              note: t(language, "Een antwoord heeft geen spreker.", "An answer has no speaker.")
            }],
            explanation: EXPLANATION(language)
          },
          {
            question: t(
              language,
              `Wat moet er in ${providerName(session.issue.provider)} staan als een antwoord later verandert?`,
              `What should ${providerName(session.issue.provider)} show when an answer changes later?`
            ),
            why: t(
              language,
              "Publiceren schrijft nu alleen de laatste versie.",
              "Publishing writes only the latest version today."
            ),
            codeRefs: [{ path: "server/Refinements.ts", line: null, note: t(language, "publish", "publish") }],
            explanation: null
          }
        ]
      }
      : round === 2
      ? {
        decisions,
        readiness: 70,
        readinessNote: t(language, "Nog één ding over de grenzen.", "One more thing about the limits."),
        questions: [
          {
            question: t(
              language,
              "Wat valt er bewust buiten deze ticket?",
              "What is deliberately out of scope for this ticket?"
            ),
            why: t(
              language,
              "Houdt de ticket klein genoeg voor één sprint.",
              "Keeps the ticket small enough for one sprint."
            ),
            codeRefs: [],
            explanation: null
          },
          {
            question: t(
              language,
              "Hoe weten we na de release dat het werkt?",
              "How do we know after the release that it works?"
            ),
            why: t(language, "Geeft de acceptatiecriteria.", "Gives the acceptance criteria."),
            codeRefs: [],
            explanation: null
          }
        ]
      }
      : {
        decisions,
        readiness: 90,
        readinessNote: t(language, "Klaar om te schrijven.", "Ready to write."),
        questions: []
      }
    return { output, agentSessionId: undefined }
  })

const draft = (session: Session, onActivity: OnActivity) =>
  Effect.gen(function*() {
    const { language } = session
    yield* pretend(onActivity, ["Reading the transcript", "Writing the ticket"])
    const answers = session.questions
      .filter((q) => q.status === "answered")
      .map((q) => {
        const said = session.transcript.filter((s) => s.questionId === q.id).map((s) => s.text).join(" ")
        return `- **${q.text}** ${said}`
      })
    const decided = liveDecisions(session).map((d) => `- ${d.text}`)
    const output: Draft = {
      title: session.issue.title,
      description: [
        `## ${t(language, "Doel", "Goal")}`,
        session.issue.description || t(language, "(geen beschrijving)", "(no description)"),
        "",
        `## ${t(language, "Besproken", "Discussed")}`,
        ...(answers.length > 0 ? answers : [t(language, "- Nog niets beantwoord.", "- Nothing answered yet.")]),
        "",
        `## ${t(language, "Besluiten", "Decisions")}`,
        ...(decided.length > 0 ? decided : [t(language, "- Nog niets besloten.", "- Nothing decided yet.")]),
        "",
        `## ${t(language, "Acceptatiecriteria", "Acceptance criteria")}`,
        `- [ ] ${t(language, "Werkt zoals hierboven besproken.", "Works as discussed above.")}`,
        "",
        `_${t(language, "Demomodus: geschreven zonder Claude.", "Demo mode: written without Claude.")}_`
      ].join("\n")
    }
    return { output, agentSessionId: undefined }
  })

const triage = (inputs: ReadonlyArray<TriageInput>, language: Language) =>
  Effect.gen(function*() {
    yield* Effect.sleep("1200 millis")
    const read = inputs.map(({ blockedBy, issue }) => {
      const text = `${issue.description} ${issue.comments.map((c) => c.body).join(" ")}`.toLowerCase()
      if (blockedBy.length > 0) return { iid: issue.iid, status: "blocked" as const, note: "" }
      if (/wait|wacht|no answer|geen antwoord/.test(text)) {
        return {
          iid: issue.iid,
          status: "unclear" as const,
          note: t(language, "Wacht op de klant", "Waits on the customer")
        }
      }
      if (/whole|every|hele|alle /.test(text)) {
        return { iid: issue.iid, status: "too-big" as const, note: t(language, "Eerst opsplitsen", "Split it first") }
      }
      return { iid: issue.iid, status: "ready" as const, note: "" }
    })
    const order = { ready: 0, unclear: 1, "too-big": 2, blocked: 3 }
    const issues = [...read].sort((a, b) => order[a.status] - order[b.status])
    const first = issues.find((i) => i.status === "ready")
    return {
      suggestion: first
        ? t(
          language,
          `Begin met #${first.iid}: klaar en niet geblokkeerd.`,
          `Start with #${first.iid}: ready and not blocked.`
        )
        : "",
      issues
    } satisfies Triage
  })

export const layer = Layer.succeed(
  Claude,
  Claude.of({
    status: Effect.succeed({ ready: true, detail: "Demo mode: Claude's answers are scripted." }),
    lastKnownReady: Effect.succeed(true),
    grill,
    draft,
    triage
  })
)
