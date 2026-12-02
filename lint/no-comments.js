const directive =
  /^\s*(oxlint-|eslint-|@effect-diagnostics|@ts-(expect-error|ignore|nocheck|check)\b|\/\s*<reference\b|#__PURE__|@__PURE__|@vite-ignore)/

const isAllowed = (comment) => comment.type === "Shebang" || directive.test(comment.value)

const removalRange = (text, [start, end]) => {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1
  const lineEnd = text.indexOf("\n", end) === -1 ? text.length : text.indexOf("\n", end)
  const before = text.slice(lineStart, start)
  const after = text.slice(end, lineEnd)
  if (before.trim() === "" && after.trim() === "") {
    return [lineStart, lineEnd === text.length ? lineEnd : lineEnd + 1]
  }
  if (after.trim() === "") return [start - (before.length - before.trimEnd().length), end]
  return [start, end + (after.length - after.trimStart().length)]
}

const adjacentRuns = (text, comments) => {
  const runs = []
  for (const comment of comments) {
    const last = runs.at(-1)
    if (last && text.slice(last.at(-1).range[1], comment.range[0]).trim() === "") last.push(comment)
    else runs.push([comment])
  }
  return runs
}

const noComments = {
  meta: {
    type: "suggestion",
    fixable: "code",
    docs: { description: "Disallow comments other than tool directives: say it in names and structure instead." },
    messages: { comment: "No comments: put the intent in a name, a type or a smaller function." }
  },
  create(context) {
    const { sourceCode } = context
    const { text } = sourceCode
    return {
      Program() {
        const reported = sourceCode.getAllComments().filter((comment) => !isAllowed(comment))
        for (const run of adjacentRuns(text, reported)) {
          const range = [removalRange(text, run[0].range)[0], removalRange(text, run.at(-1).range)[1]]
          run.forEach((comment, index) =>
            context.report({
              loc: comment.loc,
              messageId: "comment",
              ...(index === 0 ? { fix: (fixer) => fixer.removeRange(range) } : {})
            })
          )
        }
      }
    }
  }
}

export default {
  meta: { name: "local" },
  rules: { "no-comments": noComments }
}
