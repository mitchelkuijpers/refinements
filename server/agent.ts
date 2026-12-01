import { query, type Options } from "@anthropic-ai/claude-agent-sdk"
import path from "node:path"
import { demo } from "./demo.ts"
import type { CodeRef, Draft, Issue, Language, Session } from "../src/domain/Session.ts"

// The grilling agent is Claude Code running read-only in the project's
// checkout. Every round resumes the same agent session, so what it learned
// about the code in round one is still there in round five.

const model = () => process.env.CLAUDE_MODEL ?? "claude-opus-5-5"

const languageName = (language: Language) => (language === "nl" ? "Dutch" : "English")

export interface AgentState {
  readonly agentSessionId?: string | undefined
  // How many transcript segments the agent has already been shown.
  readonly agentCursor?: number | undefined
}

export type StoredSession = Session & AgentState

export interface GrillResult {
  readonly questions: ReadonlyArray<{
    question: string
    why: string
    codeRefs: ReadonlyArray<CodeRef>
    explanation: string | null
  }>
  readonly readiness: number
  readonly readinessNote: string
}

const GRILL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["questions", "readiness", "readinessNote"],
  properties: {
    questions: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["question", "why", "codeRefs", "explanation"],
        properties: {
          question: { type: "string", description: "One short, concrete question in a single sentence of at most 20 words, that the team can answer out loud. No preamble or explanation: the reason goes in why, code details in codeRefs." },
          why: { type: "string", description: "One sentence: what goes wrong in the ticket or the code if this stays unanswered." },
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
            description: "Optional HTML fragment that makes the question easier to discuss, or null. See the system prompt for when and how."
          }
        }
      }
    },
    readiness: { type: "integer", minimum: 0, maximum: 100, description: "How ready the ticket is to be picked up, 0-100." },
    readinessNote: { type: "string", description: "One short sentence on what is still missing, or why it is ready." }
  }
} as const

const DRAFT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "description"],
  properties: {
    title: { type: "string" },
    description: { type: "string", description: "The full issue description in GitLab Flavored Markdown." }
  }
} as const

const systemAppend = (language: Language) => `
You are facilitating a backlog refinement for a software team. The team sits
around one laptop and talks about a GitLab issue; their speech is transcribed
by a local speech-to-text model, so expect transcription errors and mixed
Dutch and English, and read it charitably.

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
important question first. When nothing important is open, return no
questions and a high readiness.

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

Write every question, reason, note and explanation in ${languageName(language)}.
`.trim()

const issueContext = (session: Session) => {
  const { issue } = session
  const comments = issue.comments.length === 0
    ? "(none)"
    : issue.comments.map((c) => `- ${c.author}: ${c.body}`).join("\n")
  return [
    `# Issue ${issue.projectPath}#${issue.iid}: ${issue.title}`,
    issue.labels.length > 0 ? `Labels: ${issue.labels.join(", ")}` : "",
    "",
    "## Description",
    issue.description.trim() || "(empty)",
    "",
    "## Comments",
    comments
  ].join("\n")
}

const segmentText = (session: Session, from: number) => {
  const lines = session.transcript.slice(from).map((segment) => {
    if (segment.kind === "answer" && segment.questionId) {
      const question = session.questions.find((q) => q.id === segment.questionId)
      return `Answer to "${question?.text ?? segment.questionId}":\n${segment.text}`
    }
    return `Discussion:\n${segment.text}`
  })
  return lines.length === 0 ? "(nothing new was said)" : lines.join("\n\n")
}

const skipped = (session: Session) => {
  const list = session.questions.filter((q) => q.status === "skipped").map((q) => `- ${q.text}`)
  return list.length === 0 ? "" : `\n\nThe team chose to skip these questions; don't ask them again:\n${list.join("\n")}`
}

const firstPrompt = (session: Session) => `${issueContext(session)}

## What the team said so far
${segmentText(session, 0)}${skipped(session)}

Explore the code base as far as you need, then give your first round of questions.`

const nextPrompt = (session: StoredSession) => `## New since your last questions
${segmentText(session, session.agentCursor ?? 0)}${skipped(session)}

Check the code again where the answers raise something new, then give your next round of questions.`

const draftPrompt = (session: Session) => `${issueContext(session)}

## Full refinement transcript
${segmentText(session, 0)}

Now write the refined issue in ${languageName(session.language)}, in GitLab
Flavored Markdown, for the developer who will build it. Keep the original
intent. Use these sections, with headings in ${languageName(session.language)}:
goal and context, scope, out of scope, acceptance criteria as a task list
(\`- [ ]\`), technical notes that reference the relevant files as
\`path/to/file.ts\`, and open questions. Only state decisions the team actually
made; anything still undecided goes under open questions. Be concise. Don't
include the transcript; it is attached separately.`

interface RunOptions {
  readonly session: StoredSession
  readonly prompt: string
  readonly schema: Record<string, unknown>
  readonly resume: string | undefined
  readonly onActivity: (line: string) => void
}

const describeTool = (name: string, input: Record<string, unknown>, cwd: string) => {
  const rel = (p: unknown) => (typeof p === "string" ? path.relative(cwd, path.resolve(cwd, p)) || "." : "")
  switch (name) {
    case "Read":
      return `Reading ${rel(input.file_path)}`
    case "Grep":
      return `Searching for “${String(input.pattern ?? "")}”${input.path ? ` in ${rel(input.path)}` : ""}`
    case "Glob": {
      // A bare wildcard says nothing; name what it looks for, or just "files".
      const pattern = String(input.pattern ?? "")
      return /^[*/.]*$/.test(pattern) ? "Looking through the files" : `Looking for ${pattern}`
    }
    default:
      return `Using ${name}`
  }
}

const runAgent = async ({ onActivity, prompt, resume, schema, session }: RunOptions) => {
  const options: Options = {
    cwd: session.repoPath,
    model: model(),
    tools: ["Read", "Grep", "Glob"],
    allowedTools: ["Read", "Grep", "Glob"],
    permissionMode: "dontAsk",
    // Pick up the project's CLAUDE.md, but not the developer's own settings.
    settingSources: ["project"],
    systemPrompt: { type: "preset", preset: "claude_code", append: systemAppend(session.language) },
    outputFormat: { type: "json_schema", schema },
    maxTurns: 60,
    ...(resume ? { resume } : {})
  }
  let agentSessionId: string | undefined
  for await (const message of query({ prompt, options })) {
    if ("session_id" in message && typeof message.session_id === "string") agentSessionId = message.session_id
    if (message.type === "assistant") {
      for (const block of message.message.content) {
        if (block.type === "tool_use") {
          onActivity(describeTool(block.name, block.input as Record<string, unknown>, session.repoPath))
        }
      }
    }
    if (message.type === "result") {
      if (message.subtype !== "success") {
        throw new Error(`The agent stopped: ${message.subtype}`)
      }
      if (message.structured_output === undefined) throw new Error("The agent gave no structured answer.")
      return { output: message.structured_output, agentSessionId }
    }
  }
  throw new Error("The agent ended without a result.")
}

// Resume the agent's session when there is one; if it's gone (another
// machine, a cleared ~/.claude), start over with the full context.
const withResume = async <A>(
  session: StoredSession,
  fresh: string,
  resumed: string,
  schema: Record<string, unknown>,
  onActivity: (line: string) => void
) => {
  if (session.agentSessionId) {
    try {
      const result = await runAgent({ session, prompt: resumed, schema, resume: session.agentSessionId, onActivity })
      return { output: result.output as A, agentSessionId: result.agentSessionId ?? session.agentSessionId }
    } catch (error) {
      onActivity("Starting a fresh agent session")
      console.warn("[agent] resume failed, starting fresh:", (error as Error).message)
    }
  }
  const result = await runAgent({ session, prompt: fresh, schema, resume: undefined, onActivity })
  return { output: result.output as A, agentSessionId: result.agentSessionId }
}

export const grill = async (session: StoredSession, onActivity: (line: string) => void) =>
  demo() ? (await import("./agent-fake.ts")).grill(session, onActivity) : withResume<GrillResult>(session, firstPrompt(session), nextPrompt(session), GRILL_SCHEMA, onActivity)

export const draft = async (session: StoredSession, onActivity: (line: string) => void) =>
  demo() ? (await import("./agent-fake.ts")).draft(session, onActivity) : withResume<Draft>(session, draftPrompt(session), draftPrompt(session), DRAFT_SCHEMA, onActivity)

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

// "Help me pick": one quick pass over the waiting issues, without the code,
// for an order to take them in and a word on the ones that aren't ready.
export interface TriageInput {
  readonly issue: Issue
  readonly blockedBy: ReadonlyArray<string>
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
            description: "ready: can be refined now. unclear: waits on something outside the team, or it's unclear what is asked. blocked: has an open blocker. too-big: should be split before refining."
          },
          note: { type: "string", description: "At most 6 words on why, empty for ready." }
        }
      }
    }
  }
} as const

export const triage = async (inputs: ReadonlyArray<TriageInput>, language: Language) => {
  if (demo()) return (await import("./agent-fake.ts")).triage(inputs, language)
  const issues = inputs.map(({ blockedBy, issue }) => [
    `## #${issue.iid} ${issue.title}`,
    blockedBy.length > 0 ? `Blocked by (open): ${blockedBy.join(", ")}` : "No open blockers.",
    issue.description.trim() || "(no description)",
    ...issue.comments.map((c) => `> ${c.author}: ${c.body}`)
  ].join("\n")).join("\n\n")
  const prompt = `The team is about to refine tickets. These issues wait for refinement:

${issues}

Put them in the order to refine them and say for each one whether it's ready. Write the suggestion and notes in ${languageName(language)}.`
  for await (const message of query({
    prompt,
    options: {
      model: model(),
      tools: [],
      permissionMode: "dontAsk",
      settingSources: [],
      outputFormat: { type: "json_schema", schema: TRIAGE_SCHEMA },
      maxTurns: 3
    }
  })) {
    if (message.type === "result") {
      if (message.subtype !== "success" || message.structured_output === undefined) {
        throw new Error(`Claude couldn't sort the issues: ${message.subtype}`)
      }
      return message.structured_output as {
        suggestion: string
        issues: Array<{ iid: number; status: "ready" | "unclear" | "blocked" | "too-big"; note: string }>
      }
    }
  }
  throw new Error("Claude ended without an answer.")
}
