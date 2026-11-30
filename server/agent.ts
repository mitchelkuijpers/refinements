import { query, type Options } from "@anthropic-ai/claude-agent-sdk"
import path from "node:path"
import type { CodeRef, Draft, Language, Session } from "../src/domain/Session.ts"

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
  readonly questions: ReadonlyArray<{ question: string; why: string; codeRefs: ReadonlyArray<CodeRef> }>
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
        required: ["question", "why", "codeRefs"],
        properties: {
          question: { type: "string", description: "One concrete question, at most two short sentences (about 35 words), that the team can answer out loud in under a minute. Put code details in codeRefs, not here." },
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
Bad questions are generic ("Have you thought about edge cases?"). Keep each
question short enough to read aloud in one breath; the evidence goes in the
code references. Never ask
again about something the team already answered or skipped. Ask the most
important question first. When nothing important is open, return no
questions and a high readiness.

Write every question, reason and note in ${languageName(language)}.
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
    case "Glob":
      return `Looking for ${String(input.pattern ?? "files")}`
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

export const grill = (session: StoredSession, onActivity: (line: string) => void) =>
  withResume<GrillResult>(session, firstPrompt(session), nextPrompt(session), GRILL_SCHEMA, onActivity)

export const draft = (session: StoredSession, onActivity: (line: string) => void) =>
  withResume<Draft>(session, draftPrompt(session), draftPrompt(session), DRAFT_SCHEMA, onActivity)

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
