import {
  type AccountInfo,
  type Options,
  query,
  type SDKMessage,
  type SDKUserMessage
} from "@anthropic-ai/claude-agent-sdk"
import { Config, Context, Effect, Layer, Option, Path, Ref, Schema, Semaphore, Stream } from "effect"
import { ClaudeError } from "../src/domain/Api.ts"
import { Triage } from "../src/domain/Project.ts"
import { type Provider, providerName } from "../src/domain/Provider.ts"
import {
  checklistOf,
  CodeRef,
  commentNumber,
  type Decision,
  decisionsOf,
  Draft,
  type GrillAsk,
  hasChecklist,
  isEarlierRefinement,
  type Issue,
  type Language,
  liveDecisions,
  replacementOf,
  type Session
} from "../src/domain/Session.ts"
import { DemoMode } from "./Demo.ts"
import type { StoredSession } from "./SessionStore.ts"

const GrillCheck = Schema.Struct({ clear: Schema.Boolean, note: Schema.String })

export const GrillOutput = Schema.Struct({
  questions: Schema.Array(Schema.Struct({
    question: Schema.String,
    why: Schema.String,
    codeRefs: Schema.Array(CodeRef),
    explanation: Schema.NullOr(Schema.String)
  })),
  decisions: Schema.Array(Schema.Struct({
    decision: Schema.String,
    question: Schema.NullOr(Schema.String),
    comment: Schema.NullOr(Schema.Finite),
    differsFromComment: Schema.NullOr(Schema.Finite),
    differsNote: Schema.NullOr(Schema.String),
    replaces: Schema.NullOr(Schema.String)
  })),
  checklist: Schema.Struct({
    goal: GrillCheck,
    scope: GrillCheck,
    outOfScope: GrillCheck,
    acceptance: GrillCheck,
    technical: GrillCheck
  })
})
export type GrillOutput = typeof GrillOutput.Type

export interface TriageInput {
  readonly issue: Issue
  readonly blockedBy: ReadonlyArray<string>
}

export type OnActivity = (line: string) => Effect.Effect<void>

export interface AgentRun<A> {
  readonly output: A
  readonly agentSessionId: string | undefined
}

export interface ClaudeStatus {
  readonly ready: boolean
  readonly detail: string
}

export class Claude extends Context.Service<Claude, {
  readonly status: Effect.Effect<ClaudeStatus>
  readonly lastKnownReady: Effect.Effect<boolean>
  readonly grill: (
    session: StoredSession,
    ask: GrillAsk,
    onActivity: OnActivity
  ) => Effect.Effect<AgentRun<GrillOutput>, ClaudeError>
  readonly draft: (session: StoredSession, onActivity: OnActivity) => Effect.Effect<AgentRun<Draft>, ClaudeError>
  readonly revise: (
    session: StoredSession,
    instruction: string,
    onActivity: OnActivity
  ) => Effect.Effect<AgentRun<Draft>, ClaudeError>
  readonly triage: (inputs: ReadonlyArray<TriageInput>, language: Language) => Effect.Effect<Triage, ClaudeError>
}>()("refinements/Claude") {
  static readonly layer = Layer.unwrap(Effect.gen(function*() {
    if (yield* DemoMode) return (yield* Effect.promise(() => import("./ClaudeFake.ts"))).layer
    return layerLive
  }))
}

const languageName = (language: Language) => (language === "nl" ? "Dutch" : "English")

const CHECK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["clear", "note"],
  properties: {
    clear: { type: "boolean", description: "True when the team settled enough to write this section." },
    note: {
      type: "string",
      description:
        "One short sentence. When clear: what was settled. When open: exactly what is still open, so it can go under open questions."
    }
  }
} as const

const GRILL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["questions", "decisions", "checklist"],
  properties: {
    questions: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["question", "why", "codeRefs", "explanation"],
        properties: {
          question: {
            type: "string",
            description:
              "One short, concrete question in a single sentence of at most 20 words, that the team can answer out loud. No preamble or explanation: the reason goes in why, code details in codeRefs."
          },
          why: {
            type: "string",
            description: "One sentence: what goes wrong in the ticket or the code if this stays unanswered."
          },
          codeRefs: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["path", "line", "note"],
              properties: {
                path: { type: "string", description: "Path relative to the repository root." },
                line: { type: ["integer", "null"] },
                note: { type: "string", description: "What this code shows, in a few words." }
              }
            }
          },
          explanation: {
            type: ["string", "null"],
            description:
              "Optional HTML fragment that makes the question easier to discuss, or null. See the system prompt for when and how."
          }
        }
      }
    },
    decisions: {
      type: "array",
      description: "Decisions that are new since your last answer. Empty when nothing new was decided.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["decision", "question", "comment", "differsFromComment", "differsNote", "replaces"],
        properties: {
          decision: { type: "string", description: "One sentence, stated as a fact: what was decided." },
          question: { type: ["string", "null"], description: "The id of the question this answers (q:…), or null." },
          comment: {
            type: ["integer", "null"],
            description: "The number of the issue comment this comes from (c1 is 1), or null when the team decided it."
          },
          differsFromComment: {
            type: ["integer", "null"],
            description: "The number of an issue comment this decision goes against, or null."
          },
          differsNote: {
            type: ["string", "null"],
            description: "One sentence on how the decision differs from that comment, or null."
          },
          replaces: {
            type: ["string", "null"],
            description: "The id of an earlier decision (d:…) this one overrides, or null."
          }
        }
      }
    },
    checklist: {
      type: "object",
      additionalProperties: false,
      description:
        "Where the ticket stands, one entry per section of the ticket you will write. See the system prompt for what each needs.",
      required: ["goal", "scope", "outOfScope", "acceptance", "technical"],
      properties: {
        goal: CHECK_SCHEMA,
        scope: CHECK_SCHEMA,
        outOfScope: CHECK_SCHEMA,
        acceptance: CHECK_SCHEMA,
        technical: CHECK_SCHEMA
      }
    }
  }
} as const

const draftSchema = (provider: Provider) => ({
  type: "object",
  additionalProperties: false,
  required: ["title", "description"],
  properties: {
    title: { type: "string" },
    description: {
      type: "string",
      description: `The full issue description in ${providerName(provider)} Flavored Markdown.`
    }
  }
} as const)

const systemAppend = (provider: Provider, language: Language) =>
  `
You are facilitating a backlog refinement for a software team. The team sits
around one laptop and talks about a ${providerName(provider)} issue; their speech is transcribed
by a local speech-to-text model, so expect transcription errors and mixed
Dutch and English, and read it charitably. When the paragraphs of a passage
start with a name and a colon, the recorder labelled who was speaking; a
name like "Speaker 1" is a voice it could not put a name to.

Your job is to "grill" the team: ask the questions that make the ticket ready
to build. Ground every question in the actual code base in your working
directory, which you can read but never change. Look for where the feature
lives, what the code does today, the edge cases and states the code reveals,
places that would also need to change, and contradictions between what the
team says and what the code does.

Good questions are concrete and cite the code ("OrderService.cancel() only
handles unpaid orders; should a paid order be refundable from this screen?").
Bad questions are generic ("Have you thought about edge cases?"). The
question is shown alone, in large type, so keep it to one sentence of at most
20 words, short enough to read aloud in one breath. Never explain the
question inside it; the reason goes in "why" and the evidence in the code
references. Never ask
again about something the team already answered or skipped. Ask the most
important question first.

Every round, also return the checklist: where the ticket stands, one entry
for each section of the ticket you will write. Each is clear or open, with
one short sentence: what was settled, or exactly what is still open.
- goal: Goal and context. Why this ticket exists and for whom.
- scope: Scope. What gets built.
- outOfScope: Out of scope. What is deliberately left out. Clear once the
  team said what it won't do, or that nothing is left out on purpose.
- acceptance: Acceptance criteria. How the team knows it works, including
  the edge cases that matter. Edge cases belong here, not in a separate item.
- technical: Technical notes. Where in the code it goes and the approach,
  as far as the developer needs it.
Only mark an item clear when the team actually settled it, or the issue and
its comments already do. Your questions are about the open items. When every
item is clear, nothing important is open: return no questions.

Each question can come with an explanation: a small HTML fragment shown
next to the question, on a laptop screen. Add one only when a visual
says it faster than words: a table comparing today and the options, a state
or sequence diagram, a chart, or a short code excerpt with the relevant lines
marked. Most questions need none; then use null. Rules for the fragment:
- Only body content: no <html>, <head> or <body>. Keep it to one idea that
  fits on one screen, with a short heading (<h3>) at most.
- Everything is styled for you in the house style; don't write CSS or
  style attributes. Plain elements: h3, p, table, ul, ol, pre, code, mark,
  .muted. Ready-made blocks:
  - <div class="cards"><div class="card"><h4>…</h4><p>…</p></div>…</div>
    for options or before and after, side by side.
  - <div class="stats"><div class="stat"><b>42</b><span>label</span></div>…</div>
    for a few big numbers.
  - <div class="flow"><span>…</span><span>…</span></div> for a short chain
    of steps (A → B → C); <ol class="steps"> for numbered steps.
  - <span class="tag">…</span> for a short label, <div class="callout">…</div>
    for the one thing to notice, <dl class="kv"> for label and value pairs.
  - In <pre>, wrap lines in <span class="add"> or <span class="del"> to
    show a change.
  - Add good, warn or bad to a card, stat, flow step, tag or callout to
    colour it (for example class="card bad").
- Diagrams: write Mermaid in <pre class="mermaid">…</pre>; it is rendered for
  you.
- Charts: a <canvas> plus a <script> that uses the global Chart (Chart.js 4).
  Leave out colours and fonts; they are set for you.
- No other scripts, no images, no links, no network requests.

Keep a decision log as you go. In "decisions", return what was decided
since your last answer, one sentence each, stated as a fact ("Paid orders
are refunded in full via Mollie."). Only record what the team actually
settled, never your own suggestions or what is still open. Link a decision
to the question it answers. When it overrides an earlier decision, put that
decision's id in "replaces" instead of repeating the old one.

The comments on the issue often come from people outside the room:
colleagues, support, finance, the customer. Read them for decisions,
constraints and facts the ticket depends on, and return each one as a
decision with its comment number; the team confirms or rejects it. Return
every point from a comment in the same round. The decision log says which
comment each decision came from ("from c3"): never return a comment again
once it appears there, whether the team accepted or rejected it. When the
team decides something that goes against a comment, set
"differsFromComment" and say how in "differsNote".

"Earlier refinements of this issue" holds what the team decided in earlier
sessions. Those decisions still stand: never return them as decisions and
don't ask about them again, unless the team brings them up. When the team
now decides something that overrides one of them, record the new decision
and say in "differsNote" what it changes.

Write every question, reason, note, decision and explanation in ${languageName(language)}.
`.trim()

export const issueContext = (session: Session) => {
  const { issue } = session
  const dated = (c: Issue["comments"][number]) => `${c.author}${c.at ? ` · ${c.at.slice(0, 10)}` : ""}`
  const numbered = issue.comments.map((c, i) => ({ c, n: i + 1 }))
  const comments = numbered.filter(({ c }) => !isEarlierRefinement(c))
  const earlier = numbered.filter(({ c }) => isEarlierRefinement(c))
  return [
    `# Issue ${issue.projectPath}#${issue.iid}: ${issue.title}`,
    issue.labels.length > 0 ? `Labels: ${issue.labels.join(", ")}` : "",
    "",
    "## Description",
    issue.description.trim() || "(empty)",
    "",
    "## Comments",
    comments.length === 0
      ? "(none)"
      : comments.map(({ c, n }) => `### c${n} · ${dated(c)}\n${c.body}`).join("\n\n"),
    ...(earlier.length === 0
      ? []
      : ["", "## Earlier refinements of this issue", earlier.map(({ c }) => `### ${dated(c)}\n${c.body}`).join("\n\n")])
  ].join("\n")
}

const segmentText = (session: Session, from: number) => {
  const lines = session.transcript.slice(from).map((segment) => {
    if (segment.kind === "answer" && segment.questionId) {
      const question = session.questions.find((q) => q.id === segment.questionId)
      return `Answer to q:${segment.questionId} "${question?.text ?? ""}":\n${segment.text}`
    }
    if (segment.kind === "revision") return `Asked to change the written ticket:\n${segment.text}`
    return `Discussion:\n${segment.text}`
  })
  return lines.length === 0 ? "(nothing new was said)" : lines.join("\n\n")
}

const skipped = (session: Session) => {
  const list = session.questions.filter((q) => q.status === "skipped").map((q) => `- ${q.text}`)
  return list.length === 0
    ? ""
    : `\n\nThe team chose to skip these questions; don't ask them again:\n${list.join("\n")}`
}

export const decisionLog = (session: Session) => {
  const decisions = decisionsOf(session)
  const source = (d: Decision) => {
    const n = d.fromComment === null ? 0 : commentNumber(session, d.fromComment)
    return n > 0 ? ` (from c${n})` : ""
  }
  const live = decisions.filter((d) => d.status !== "rejected" && replacementOf(session, d) === undefined)
  const rejected = decisions.filter((d) => d.status === "rejected")
  const lines = live.map((d) =>
    `- d:${d.id}${source(d)}${d.status === "proposed" ? " (proposed, not confirmed yet)" : ""}: ${d.text}`
  )
  const log = lines.length === 0 ? "(nothing decided yet)" : lines.join("\n")
  const rejectedLog = rejected.length === 0
    ? ""
    : `\n\nThe team rejected these; don't record them again:\n${
      rejected.map((d) => `-${source(d)} ${d.text}`).join("\n")
    }`
  return `\n\n## Decision log\n${log}${rejectedLog}`
}

const lastChecklist = (session: Session) =>
  hasChecklist(session)
    ? `\n\n## Your checklist from last round\n${
      checklistOf(session).map((i) => `- ${i.label}: ${i.clear ? "clear" : "open"}. ${i.note}`).join("\n")
    }`
    : ""

const askHint = (session: Session, ask: GrillAsk) => {
  switch (ask) {
    case "next":
      return "Check the code again where the answers raise something new, then give your next round of questions."
    case "open": {
      const open = checklistOf(session).filter((i) => !i.clear).map((i) => i.label)
      return `The team wants to wrap up. Ask only about the checklist items that are still open (${
        open.join(", ") || "none"
      }): at most one short question each, the most important first. Questions the team didn't get to are listed as skipped; you may still ask about their subject when an open item needs it. Ask nothing about items that are clear.`
    }
    case "more":
      return "The team asked for one more round. Ask what is still worth settling before someone builds this, if anything; return no questions when nothing is."
  }
}

const firstPrompt = (session: Session, ask: GrillAsk) =>
  `${issueContext(session)}

## What the team said so far
${segmentText(session, 0)}${skipped(session)}${decisionLog(session)}${lastChecklist(session)}

${
    ask === "next"
      ? "Explore the code base as far as you need, then give your first round of questions."
      : `Explore the code base as far as you need. ${askHint(session, ask)}`
  }`

const nextPrompt = (session: StoredSession, ask: GrillAsk) =>
  `## New since your last questions
${segmentText(session, session.agentCursor ?? 0)}${skipped(session)}${decisionLog(session)}${lastChecklist(session)}

${askHint(session, ask)}`

const confirmedDecisions = (session: Session) => {
  const live = liveDecisions(session)
  return live.length === 0
    ? ""
    : `\n\n## Decisions the team confirmed\nThe ticket must follow these; they win over anything else in the transcript.\n${
      live.map((d) => `- ${d.text}`).join("\n")
    }`
}

const draftChecklist = (session: Session) =>
  hasChecklist(session)
    ? `\n\n## Where the grill left the ticket\nOpen items go under open questions, with what is still open.\n${
      checklistOf(session).map((i) => `- ${i.label}: ${i.clear ? "clear" : "OPEN"}. ${i.note}`).join("\n")
    }`
    : ""

const draftPrompt = (session: Session) =>
  `${issueContext(session)}

## Full refinement transcript
${segmentText(session, 0)}${confirmedDecisions(session)}${draftChecklist(session)}

Now write the refined issue in ${languageName(session.language)}, in ${providerName(session.issue.provider)}
Flavored Markdown, for the developer who will build it. Keep the original
intent. Use these sections, with headings in ${languageName(session.language)}:
goal and context, scope, out of scope, acceptance criteria as a task list
(\`- [ ]\`), technical notes that reference the relevant files as
\`path/to/file.ts\`, and open questions. Only state decisions the team actually
made; anything still undecided goes under open questions. Be concise. Don't
include the transcript; it is attached separately.`

const currentTicket = (session: Session) =>
  `## The ticket as it stands
# ${session.draft?.title ?? ""}

${session.draft?.description ?? ""}`

const reviseAsk = (session: Session, instruction: string) =>
  `## What the team asks to change
${instruction}

Revise the ticket. Change only what the team asked for, and keep everything
else word for word: the same title, sections, headings, order, wording and
Markdown. When the change touches more than one section (for example, moving
something from scope to out of scope), change each of those sections and
nothing more. Write in ${languageName(session.language)}. Return the whole ticket: the
title and the full description.`

const revisePrompt = (session: Session, instruction: string) =>
  `${issueContext(session)}

## Full refinement transcript
${segmentText(session, 0)}${confirmedDecisions(session)}

${currentTicket(session)}

${reviseAsk(session, instruction)}`

const reviseResumed = (session: Session, instruction: string) =>
  `${confirmedDecisions(session).trim()}

${currentTicket(session)}

${reviseAsk(session, instruction)}`

const describeTool = (path: Path.Path, cwd: string, name: string, input: Record<string, unknown>) => {
  const text = (value: unknown) => (typeof value === "string" ? value : "")
  const rel = (p: unknown) => (typeof p === "string" ? path.relative(cwd, path.resolve(cwd, p)) || "." : "")
  switch (name) {
    case "Read":
      return `Reading ${rel(input.file_path)}`
    case "Grep":
      return `Searching for “${text(input.pattern)}”${input.path ? ` in ${rel(input.path)}` : ""}`
    case "Glob": {
      const pattern = text(input.pattern)
      return /^[*/.]*$/.test(pattern) ? "Looking through the files" : `Looking for ${pattern}`
    }
    default:
      return `Using ${name}`
  }
}

const TRIAGE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["suggestion", "issues"],
  properties: {
    suggestion: {
      type: "string",
      description: "One sentence of at most 15 words: which issue to start with and why."
    },
    issues: {
      type: "array",
      description: "Every issue exactly once, in the order to refine them: ready ones first, blocked ones last.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["iid", "status", "note"],
        properties: {
          iid: { type: "number" },
          status: {
            type: "string",
            enum: ["ready", "unclear", "blocked", "too-big"],
            description:
              "ready: can be refined now. unclear: waits on something outside the team, or it's unclear what is asked. blocked: has an open blocker. too-big: should be split before refining."
          },
          note: { type: "string", description: "At most 6 words on why, empty for ready." }
        }
      }
    }
  }
} as const

const apiProviderNames: Record<string, string> = {
  bedrock: "Amazon Bedrock",
  vertex: "Google Vertex AI",
  foundry: "Microsoft Foundry",
  anthropicAws: "Claude on AWS",
  anthropicGoogleCloud: "Claude on Google Cloud",
  gateway: "a gateway"
}

const isSet = (value: string | undefined) => value !== undefined && value !== "" && value !== "none"

interface Credentials {
  readonly status: ClaudeStatus
  readonly env: NodeJS.ProcessEnv
  readonly throughApiKey: boolean
}

interface Probe {
  readonly answered: boolean
  readonly status: ClaudeStatus
}

export const statusOf = (account: AccountInfo): ClaudeStatus => {
  const provider = account.apiProvider
  if (provider !== undefined && provider !== "firstParty") {
    return { ready: true, detail: `Uses ${apiProviderNames[provider] ?? provider}.` }
  }
  if (isSet(account.email)) {
    return isSet(account.subscriptionType)
      ? { ready: true, detail: `Uses your Claude subscription (${account.subscriptionType}), as ${account.email}.` }
      : {
        ready: true,
        detail: `Signed in to Claude as ${account.email}${
          isSet(account.organization) ? ` (${account.organization})` : ""
        }.`
      }
  }
  if (isSet(account.apiKeySource)) return { ready: true, detail: `Uses the API key from ${account.apiKeySource}.` }
  if (isSet(account.tokenSource)) return { ready: true, detail: `Signed in to Claude through ${account.tokenSource}.` }
  return {
    ready: false,
    detail: "No Claude login found."
  }
}

const neverPrompt: AsyncIterable<SDKUserMessage> = {
  [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<SDKUserMessage>>(() => {}) })
}

const layerLive = Layer.effect(
  Claude,
  Effect.gen(function*() {
    const path = yield* Path.Path
    const model = yield* Config.String("CLAUDE_MODEL").pipe(Config.withDefault("claude-opus-5-5"))
    const fromSettings = yield* Config.all({
      ANTHROPIC_API_KEY: Config.String("ANTHROPIC_API_KEY").pipe(Config.option),
      CLAUDE_CONFIG_DIR: Config.String("CLAUDE_CONFIG_DIR").pipe(Config.option)
    })
    const settingsEnv = Object.fromEntries(
      Object.entries(fromSettings).flatMap(([name, value]) =>
        Option.isSome(value) && value.value.trim() !== "" ? [[name, value.value]] : []
      )
    )
    const { ANTHROPIC_API_KEY: apiKey, ...withoutApiKey }: NodeJS.ProcessEnv = { ...process.env, ...settingsEnv }
    const withApiKey = apiKey === undefined || apiKey.trim() === ""
      ? Option.none<NodeJS.ProcessEnv>()
      : Option.some<NodeJS.ProcessEnv>({ ...withoutApiKey, ANTHROPIC_API_KEY: apiKey })

    const hideApiKey = (text: string) =>
      apiKey === undefined || apiKey.trim() === "" ? text : text.replaceAll(apiKey, "(the API key)")

    const account = (env: NodeJS.ProcessEnv) =>
      Effect.gen(function*() {
        const abort = new AbortController()
        yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()))
        const session = yield* Effect.try(() =>
          query({
            prompt: neverPrompt,
            options: {
              env,
              tools: [],
              settingSources: [],
              permissionMode: "dontAsk",
              persistSession: false,
              abortController: abort
            }
          })
        )
        yield* Effect.addFinalizer(() => Effect.ignore(Effect.try(() => session.close())))
        const info = yield* Effect.tryPromise(() => session.accountInfo())
        return { answered: true, status: statusOf(info) } satisfies Probe
      }).pipe(
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: "30 seconds",
          orElse: () =>
            Effect.succeed<Probe>({
              answered: false,
              status: { ready: false, detail: "Claude didn't answer within 30 seconds." }
            })
        }),
        Effect.catch((error) =>
          Effect.succeed<Probe>({
            answered: false,
            status: {
              ready: false,
              detail: `Couldn't start Claude: ${
                hideApiKey(error.cause instanceof Error ? error.cause.message : String(error.cause))
              }`
            }
          })
        )
      )

    const loginBeforeApiKey = (lastThroughApiKey: Option.Option<Credentials>) =>
      Effect.gen(function*() {
        const login = yield* account(withoutApiKey)
        const throughLogin = (status: ClaudeStatus): Credentials => ({
          status,
          env: withoutApiKey,
          throughApiKey: false
        })
        if (Option.isNone(withApiKey) || !login.answered) return throughLogin(login.status)
        if (login.status.ready) {
          return throughLogin({ ready: true, detail: `${login.status.detail} ANTHROPIC_API_KEY is set but not used.` })
        }
        if (Option.isSome(lastThroughApiKey)) return lastThroughApiKey.value
        const keyed = yield* account(withApiKey.value)
        return { status: keyed.status, env: withApiKey.value, throughApiKey: true } satisfies Credentials
      })

    const known = yield* Ref.make(Option.none<Credentials>())
    const oneProbeAtATime = yield* Semaphore.make(1)
    const credentials = Effect.gen(function*() {
      const ready = Option.filter(yield* Ref.get(known), (last) => last.status.ready)
      if (Option.isSome(ready) && !ready.value.throughApiKey) return ready.value
      const fresh = yield* loginBeforeApiKey(ready)
      yield* Ref.set(known, Option.some(fresh))
      return fresh
    }).pipe(oneProbeAtATime.withPermits(1))
    const status = Effect.map(credentials, (last) => last.status)
    yield* Effect.forkScoped(status)

    const run = <A>(
      prompt: string,
      options: Options,
      schema: Schema.ConstraintDecoder<A>,
      onMessage: (message: SDKMessage) => Effect.Effect<void>
    ) =>
      Effect.gen(function*() {
        const abort = new AbortController()
        yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()))
        const env = Option.isNone(withApiKey) ? withoutApiKey : (yield* credentials).env
        let agentSessionId: string | undefined
        const stopped = (cause: unknown) =>
          new ClaudeError({ message: hideApiKey(cause instanceof Error ? cause.message : String(cause)) })
        const messages = yield* Effect.try({
          try: () => query({ prompt, options: { ...options, env, model, abortController: abort } }),
          catch: stopped
        })
        const result = yield* Stream.fromAsyncIterable(messages, stopped).pipe(
          Stream.tap((message) => {
            if ("session_id" in message && typeof message.session_id === "string") agentSessionId = message.session_id
            return onMessage(message)
          }),
          Stream.filter((message) => message.type === "result"),
          Stream.runHead
        )
        if (result._tag === "None") return yield* new ClaudeError({ message: "The agent ended without a result." })
        const message = result.value
        if (message.type !== "result") return yield* new ClaudeError({ message: "The agent ended without a result." })
        if (message.subtype !== "success") {
          return yield* new ClaudeError({ message: `The agent stopped: ${message.subtype}` })
        }
        const output = yield* Schema.decodeUnknownEffect(schema)(message.structured_output).pipe(
          Effect.mapError(() => new ClaudeError({ message: "The agent gave no structured answer." }))
        )
        return { output, agentSessionId }
      }).pipe(Effect.scoped)

    const inCheckout = <A>(
      session: StoredSession,
      prompt: string,
      jsonSchema: Record<string, unknown>,
      schema: Schema.ConstraintDecoder<A>,
      resume: string | undefined,
      onActivity: OnActivity
    ) =>
      run(
        prompt,
        {
          cwd: session.repoPath,
          tools: ["Read", "Grep", "Glob"],
          allowedTools: ["Read", "Grep", "Glob"],
          permissionMode: "dontAsk",
          settingSources: ["project"],
          systemPrompt: {
            type: "preset",
            preset: "claude_code",
            append: systemAppend(session.issue.provider, session.language)
          },
          outputFormat: { type: "json_schema", schema: jsonSchema },
          maxTurns: 60,
          ...(resume ? { resume } : {})
        },
        schema,
        (message) =>
          message.type === "assistant"
            ? Effect.forEach(
              message.message.content.flatMap((block) => (block.type === "tool_use" ? [block] : [])),
              (block) =>
                onActivity(describeTool(path, session.repoPath, block.name, block.input as Record<string, unknown>)),
              { discard: true }
            )
            : Effect.void
      )

    const resumeOrStartFresh = <A>(
      session: StoredSession,
      fresh: string,
      resumed: string,
      jsonSchema: Record<string, unknown>,
      schema: Schema.ConstraintDecoder<A>,
      onActivity: OnActivity
    ): Effect.Effect<AgentRun<A>, ClaudeError> => {
      const start = inCheckout(session, fresh, jsonSchema, schema, undefined, onActivity)
      if (!session.agentSessionId) return start
      const agentSessionId = session.agentSessionId
      return inCheckout(session, resumed, jsonSchema, schema, agentSessionId, onActivity).pipe(
        Effect.map((result) => ({ ...result, agentSessionId: result.agentSessionId ?? agentSessionId })),
        Effect.catch((error) =>
          Effect.logWarning("Resuming the agent failed, starting fresh", error.message).pipe(
            Effect.andThen(onActivity("Starting a fresh agent session")),
            Effect.andThen(start)
          )
        )
      )
    }

    return Claude.of({
      status,
      lastKnownReady: Effect.map(Ref.get(known), (last) => Option.isNone(last) || last.value.status.ready),
      grill: (session, ask, onActivity) =>
        resumeOrStartFresh(
          session,
          firstPrompt(session, ask),
          nextPrompt(session, ask),
          GRILL_SCHEMA,
          GrillOutput,
          onActivity
        )
          .pipe(
            Effect.withSpan("Claude.grill")
          ),
      draft: (session, onActivity) =>
        resumeOrStartFresh(
          session,
          draftPrompt(session),
          draftPrompt(session),
          draftSchema(session.issue.provider),
          Draft,
          onActivity
        ).pipe(
          Effect.withSpan("Claude.draft")
        ),
      revise: (session, instruction, onActivity) =>
        resumeOrStartFresh(
          session,
          revisePrompt(session, instruction),
          reviseResumed(session, instruction),
          draftSchema(session.issue.provider),
          Draft,
          onActivity
        ).pipe(
          Effect.withSpan("Claude.revise")
        ),
      triage: (inputs, language) => {
        const issues = inputs.map(({ blockedBy, issue }) =>
          [
            `## #${issue.iid} ${issue.title}`,
            blockedBy.length > 0 ? `Blocked by (open): ${blockedBy.join(", ")}` : "No open blockers.",
            issue.description.trim() || "(no description)",
            ...issue.comments.map((c) => `> ${c.author}: ${c.body}`)
          ].join("\n")
        ).join("\n\n")
        const prompt = `The team is about to refine tickets. These issues wait for refinement:

${issues}

Put them in the order to refine them and say for each one whether it's ready. Write the suggestion and notes in ${
          languageName(language)
        }.`
        return run(
          prompt,
          {
            tools: [],
            permissionMode: "dontAsk",
            settingSources: [],
            outputFormat: { type: "json_schema", schema: TRIAGE_SCHEMA },
            maxTurns: 3
          },
          Triage,
          () => Effect.void
        ).pipe(
          Effect.map((result) => result.output),
          Effect.mapError((error) => new ClaudeError({ message: `Claude couldn't sort the issues: ${error.message}` })),
          Effect.withSpan("Claude.triage")
        )
      }
    })
  })
)
