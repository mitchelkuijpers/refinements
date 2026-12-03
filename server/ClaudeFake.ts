import { Effect, Layer } from "effect"
import type { Triage } from "../src/domain/Project.ts"
import { providerName } from "../src/domain/Provider.ts"
import {
  type ChecklistKey,
  checklistOf,
  type Draft,
  type GrillAsk,
  isEarlierRefinement,
  type Language,
  liveDecisions,
  type Session
} from "../src/domain/Session.ts"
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

type Checklist = GrillOutput["checklist"]

const clear = (note: string) => ({ clear: true, note })
const open = (note: string) => ({ clear: false, note })

const scriptedChecklist = (language: Language, round: number): Checklist => {
  const settled: Checklist = {
    goal: clear(t(
      language,
      "Het team wil antwoorden achteraf kunnen corrigeren voordat ze gepubliceerd worden.",
      "The team wants to correct answers before they are published."
    )),
    scope: clear(t(
      language,
      "Iedereen in de sessie mag een antwoord aanpassen; support gebruikt het als eerste.",
      "Anyone in the session may change an answer; support uses it first."
    )),
    outOfScope: clear(t(
      language,
      "Een versiegeschiedenis van antwoorden valt erbuiten.",
      "A version history of answers is left out."
    )),
    acceptance: clear(t(
      language,
      "Een aangepast antwoord staat zo in de ticket en in het verslag.",
      "A changed answer shows as changed in the ticket and the comment."
    )),
    technical: clear(t(
      language,
      "Antwoorden staan in het sessiebestand; publiceren loopt via server/Refinements.ts.",
      "Answers live in the session file; publishing goes through server/Refinements.ts."
    ))
  }
  if (round >= 3) return settled
  const round2: Checklist = {
    ...settled,
    outOfScope: open(t(
      language,
      "Nog open: of een versiegeschiedenis van antwoorden in deze ticket hoort.",
      "Still open: whether a version history of answers belongs in this ticket."
    )),
    acceptance: open(t(
      language,
      "Nog open: hoe het team na de release ziet dat het werkt.",
      "Still open: how the team sees after the release that it works."
    ))
  }
  if (round === 2) return round2
  return {
    ...round2,
    scope: open(t(
      language,
      "Nog open: wie het als eerste gebruikt, en wie een antwoord mag aanpassen.",
      "Still open: who uses it first, and who may change an answer."
    ))
  }
}

const followUp = (language: Language, key: ChecklistKey): GrillOutput["questions"][number] => {
  const ask = (question: string, why: string) => ({ question, why, codeRefs: [], explanation: null })
  switch (key) {
    case "goal":
      return ask(
        t(language, "Welk probleem lost dit op, en voor wie?", "What problem does this solve, and for whom?"),
        t(language, "Zonder doel is elke oplossing goed.", "Without a goal, any solution will do.")
      )
    case "scope":
      return ask(
        t(
          language,
          "Wat is de kleinste versie die het team wil bouwen?",
          "What is the smallest version worth building?"
        ),
        t(language, "Bepaalt hoe groot de ticket wordt.", "Decides how big the ticket is.")
      )
    case "outOfScope":
      return ask(
        t(
          language,
          "Hoort een versiegeschiedenis van antwoorden in deze ticket?",
          "Does a version history of answers belong in this ticket?"
        ),
        t(language, "Houdt de ticket klein genoeg voor één sprint.", "Keeps the ticket small enough for one sprint.")
      )
    case "acceptance":
      return ask(
        t(language, "Hoe zien we na de release dat het werkt?", "How do we see after the release that it works?"),
        t(language, "Geeft de acceptatiecriteria.", "Gives the acceptance criteria.")
      )
    case "technical":
      return ask(
        t(language, "Waar in de code hoort dit thuis?", "Where in the code does this belong?"),
        t(language, "Scheelt de ontwikkelaar zoekwerk.", "Saves the developer a search.")
      )
  }
}

const grill = (session: Session, ask: GrillAsk, onActivity: OnActivity) =>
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
    const previous: Checklist = Object.fromEntries(
      checklistOf(session).map((i) => [i.key, { clear: i.clear, note: i.note }])
    ) as Checklist
    const output: GrillOutput = ask === "open"
      ? {
        decisions,
        checklist: previous,
        questions: checklistOf(session).filter((i) => !i.clear).map((i) => followUp(language, i.key))
      }
      : ask === "more" && round >= 3
      ? {
        decisions,
        checklist: scriptedChecklist(language, round),
        questions: [{
          question: t(
            language,
            "Moet support iets weten voordat dit live gaat?",
            "Does support need to know anything before this goes live?"
          ),
          why: t(language, "Niemand heeft het nog over de uitrol gehad.", "Nobody talked about the rollout yet."),
          codeRefs: [],
          explanation: null
        }]
      }
      : round === 1
      ? {
        decisions,
        checklist: scriptedChecklist(language, 1),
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
        checklist: scriptedChecklist(language, 2),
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
      : { decisions, checklist: scriptedChecklist(language, round), questions: [] }
    return { output, agentSessionId: undefined }
  })

const headings = (language: Language) => ({
  goal: t(language, "Doel en context", "Goal and context"),
  scope: "Scope",
  outOfScope: t(language, "Buiten scope", "Out of scope"),
  acceptance: t(language, "Acceptatiecriteria", "Acceptance criteria"),
  technical: t(language, "Technische notities", "Technical notes"),
  open: t(language, "Open vragen", "Open questions")
})

const draft = (session: Session, onActivity: OnActivity) =>
  Effect.gen(function*() {
    const { language } = session
    yield* pretend(onActivity, ["Reading the transcript", "Writing the ticket"])
    const items = checklistOf(session)
    const note = (key: ChecklistKey) => items.find((i) => i.key === key)
    const settled = (key: ChecklistKey, otherwise: string) => {
      const item = note(key)
      return item?.clear && item.note !== "" ? item.note : otherwise
    }
    const pending = t(language, "Nog niet besloten, zie open vragen.", "Not decided yet, see open questions.")
    const decided = liveDecisions(session).map((d) => `- ${d.text}`)
    const openItems = items.filter((i) => !i.clear).map((i) =>
      `- **${i.label}:** ${i.note || t(language, "nog niet besproken.", "not discussed yet.")}`
    )
    const heading = headings(language)
    const output: Draft = {
      title: session.issue.title,
      description: [
        `## ${heading.goal}`,
        session.issue.description || t(language, "(geen beschrijving)", "(no description)"),
        "",
        settled("goal", ""),
        "",
        `## ${heading.scope}`,
        `- ${settled("scope", pending)}`,
        ...decided,
        `- ${
          t(language, "Een aangepast antwoord is gemarkeerd als aangepast.", "A changed answer is marked as changed.")
        }`,
        `- ${
          t(
            language,
            "De sessielijst laat zien welke sessies een aangepast antwoord hebben.",
            "The session list shows which sessions have a changed answer."
          )
        }`,
        "",
        `## ${heading.outOfScope}`,
        `- ${settled("outOfScope", pending)}`,
        "",
        `## ${heading.acceptance}`,
        `- [ ] ${settled("acceptance", pending)}`,
        `- [ ] ${
          t(
            language,
            "Een antwoord aanpassen werkt ook nadat het is uitgeschreven.",
            "Changing an answer works after it was transcribed."
          )
        }`,
        "",
        `## ${heading.technical}`,
        `- ${settled("technical", pending)}`,
        "- `src/pages/sessions/SessionPage.ts`, `server/TranscriptNote.ts`",
        "",
        `## ${heading.open}`,
        ...(openItems.length > 0 ? openItems : [t(language, "- Geen.", "- None.")])
      ].filter((line, index, all) => !(line === "" && all[index - 1] === "")).join("\n")
    }
    return { output, agentSessionId: undefined }
  })

interface Part {
  readonly heading: string | null
  readonly lines: ReadonlyArray<string>
}

const partsOf = (description: string): ReadonlyArray<Part> =>
  description.split("\n").reduce<Array<Part>>((parts, line) => {
    const heading = line.match(/^##\s+(.*)$/)
    if (heading) return [...parts, { heading: heading[1]!.trim(), lines: [] }]
    const last = parts.at(-1)
    return last === undefined
      ? [{ heading: null, lines: [line] }]
      : [...parts.slice(0, -1), { ...last, lines: [...last.lines, line] }]
  }, [])

const joined = (parts: ReadonlyArray<Part>) =>
  parts.map((p) => [...(p.heading === null ? [] : [`## ${p.heading}`]), ...p.lines].join("\n")).join("\n")

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? [])

const scriptedRevision = (session: Session, instruction: string): Draft => {
  const ticket = session.draft ?? { title: session.issue.title, description: "" }
  const heading = headings(session.language)
  const parts = partsOf(ticket.description)
  const find = (name: string) => parts.findIndex((p) => p.heading === name)
  const bullets = (part: Part) => part.lines.filter((l) => l.startsWith("- "))
  const asked = instruction.toLowerCase()
  const scope = find(heading.scope)
  const out = find(heading.outOfScope)
  if (
    /out of scope|buiten (de )?scope|follow-up|vervolg|leave out|take .*out|haal .*weg/.test(asked) && scope >= 0 &&
    out >= 0
  ) {
    const wanted = words(instruction)
    const candidates = bullets(parts[scope]!)
    const scored = candidates.map((line) => [...words(line)].filter((w) => wanted.has(w)).length)
    const best = Math.max(0, ...scored)
    const moved = best > 0 ? candidates[scored.indexOf(best)]! : candidates.at(-1)
    if (moved !== undefined) {
      const next = parts.map((part, index) => {
        if (index === scope) return { ...part, lines: part.lines.filter((l) => l !== moved) }
        if (index !== out) return part
        const lastBullet = part.lines.findLastIndex((l) => l.startsWith("- "))
        const lines = [...part.lines]
        lines.splice(lastBullet + 1, 0, `${moved}${t(session.language, " Een vervolgticket.", " A follow-up ticket.")}`)
        return { ...part, lines }
      })
      return { title: ticket.title, description: joined(next) }
    }
  }
  if (/decision|besluit/.test(asked)) {
    const missing = liveDecisions(session).filter((d) => !ticket.description.includes(d.text))
    const next = parts.map((part, index) => {
      if (index !== scope) return part
      const lastBullet = part.lines.findLastIndex((l) => l.startsWith("- "))
      const lines = [...part.lines]
      lines.splice(lastBullet + 1, 0, ...missing.map((d) => `- ${d.text}`))
      return { ...part, lines }
    })
    return { title: ticket.title, description: joined(next) }
  }
  const target = /accept|criteri|test/.test(asked)
    ? find(heading.acceptance)
    : /technical|technisch|code|file|bestand/.test(asked)
    ? find(heading.technical)
    : /question|vraag/.test(asked)
    ? find(heading.open)
    : scope
  if (target < 0) return ticket
  const bullet = `- ${target === find(heading.acceptance) ? "[ ] " : ""}${instruction.trim().replace(/\.?$/, ".")}`
  const next = parts.map((part, index) => {
    if (index !== target) return part
    const lastBullet = part.lines.findLastIndex((l) => l.startsWith("- "))
    const lines = [...part.lines]
    lines.splice(lastBullet + 1, 0, bullet)
    return { ...part, lines }
  })
  return { title: ticket.title, description: joined(next) }
}

const revise = (session: Session, instruction: string, onActivity: OnActivity) =>
  Effect.gen(function*() {
    yield* pretend(onActivity, ["Reading the ticket", "Changing what was asked", "Checking the rest stayed the same"])
    return { output: scriptedRevision(session, instruction), agentSessionId: undefined }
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
    revise,
    triage
  })
)
