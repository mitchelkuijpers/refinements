import { Effect, FileSystem, Path } from "effect"
import type { CodeRef } from "../src/domain/Session.ts"

const SNIPPET_LINES = 5
const LONGEST_FILE_BYTES = 1024 * 1024
const LONGEST_LINE_CHARS = 240

export const makeWithSnippets = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return Effect.fnUntraced(function*(repoPath: string, refs: ReadonlyArray<CodeRef>) {
    const root = yield* fs.realPath(repoPath).pipe(Effect.option)

    const snippetOf = (ref: CodeRef) =>
      Effect.gen(function*() {
        if (root._tag === "None" || ref.line === null || !Number.isInteger(ref.line) || ref.line < 1) return undefined
        if (path.isAbsolute(ref.path) || ref.path.split(/[\\/]/).includes("..")) return undefined
        const file = yield* fs.realPath(path.join(root.value, ref.path))
        const inside = path.relative(root.value, file)
        if (
          inside === "" || inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)
        ) return undefined
        const info = yield* fs.stat(file)
        if (info.type !== "File" || Number(info.size) > LONGEST_FILE_BYTES) return undefined
        const text = yield* fs.readFileString(file)
        if (text.includes("\u0000")) return undefined
        const all = text.split(/\r?\n/)
        if (all.at(-1) === "") all.pop()
        const lines = all.slice(ref.line - 1, ref.line - 1 + SNIPPET_LINES)
        if (lines.length === 0) return undefined
        return {
          start: ref.line,
          lines: lines.map((line) => line.length > LONGEST_LINE_CHARS ? `${line.slice(0, LONGEST_LINE_CHARS)}…` : line)
        }
      }).pipe(Effect.orElseSucceed(() => undefined))

    return yield* Effect.forEach(refs, (ref) =>
      Effect.map(snippetOf(ref), (snippet): CodeRef => {
        const { snippet: _, ...rest } = ref
        return snippet === undefined ? rest : { ...rest, snippet }
      }), { concurrency: 4 })
  })
})
