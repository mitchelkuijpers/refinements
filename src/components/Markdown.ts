import type { Html } from "@effect/ui/html"

// Just enough GitLab Markdown to read an issue nicely: headings, paragraphs,
// task lists, bullet and numbered lists, fenced code, inline code, bold and
// links. Built as elements, never as HTML strings, so an issue can't inject
// markup.

type Block =
  | { readonly _tag: "Heading"; readonly level: number; readonly text: string }
  | { readonly _tag: "Paragraph"; readonly text: string }
  | { readonly _tag: "List"; readonly ordered: boolean; readonly items: ReadonlyArray<{ text: string; task: boolean | null }> }
  | { readonly _tag: "Code"; readonly text: string }
  | { readonly _tag: "Quote"; readonly text: string }
  | { readonly _tag: "Rule" }

const parse = (source: string): ReadonlyArray<Block> => {
  const lines = source.replace(/\r\n/g, "\n").split("\n")
  const blocks: Array<Block> = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (line.trim() === "") {
      i++
      continue
    }
    if (line.trim().startsWith("```")) {
      const code: Array<string> = []
      i++
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) code.push(lines[i++]!)
      i++
      blocks.push({ _tag: "Code", text: code.join("\n") })
      continue
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      blocks.push({ _tag: "Heading", level: heading[1]!.length, text: heading[2]! })
      i++
      continue
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      blocks.push({ _tag: "Rule" })
      i++
      continue
    }
    if (/^\s*>/.test(line)) {
      const quote: Array<string> = []
      while (i < lines.length && /^\s*>/.test(lines[i]!)) quote.push(lines[i++]!.replace(/^\s*>\s?/, ""))
      blocks.push({ _tag: "Quote", text: quote.join(" ") })
      continue
    }
    const listItem = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/
    if (listItem.test(line)) {
      const ordered = /^\s*\d/.test(line)
      const items: Array<{ text: string; task: boolean | null }> = []
      while (i < lines.length && listItem.test(lines[i]!)) {
        const text = lines[i]!.match(listItem)![2]!
        const task = text.match(/^\[([ xX])\]\s+(.*)$/)
        items.push(task ? { text: task[2]!, task: task[1] !== " " } : { text, task: null })
        i++
        // Continuation lines of the same item.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !listItem.test(lines[i]!)) {
          items[items.length - 1] = { ...items[items.length - 1]!, text: `${items[items.length - 1]!.text} ${lines[i]!.trim()}` }
          i++
        }
      }
      blocks.push({ _tag: "List", ordered, items })
      continue
    }
    const paragraph: Array<string> = []
    while (
      i < lines.length && lines[i]!.trim() !== "" && !/^(#{1,6}\s|```|\s*>|\s*(?:[-*+]|\d+[.)])\s)/.test(lines[i]!)
    ) paragraph.push(lines[i++]!.trim())
    blocks.push({ _tag: "Paragraph", text: paragraph.join(" ") })
  }
  return blocks
}

type Token =
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "Code"; readonly text: string }
  | { readonly _tag: "Bold"; readonly text: string }
  | { readonly _tag: "Link"; readonly text: string; readonly href: string }

const tokenize = (text: string): ReadonlyArray<Token> => {
  const tokens: Array<Token> = []
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)\s]+\))|(https?:\/\/[^\s)]+)/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) tokens.push({ _tag: "Text", text: text.slice(last, match.index) })
    const [token] = match
    if (token.startsWith("`")) tokens.push({ _tag: "Code", text: token.slice(1, -1) })
    else if (token.startsWith("**")) tokens.push({ _tag: "Bold", text: token.slice(2, -2) })
    else if (token.startsWith("[")) {
      const [, label, href] = token.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/)!
      tokens.push({ _tag: "Link", text: label!, href: href! })
    } else tokens.push({ _tag: "Link", text: token, href: token })
    last = match.index + token.length
  }
  if (last < text.length) tokens.push({ _tag: "Text", text: text.slice(last) })
  return tokens
}

export const Inline = <M>(h: Html.H<M>, text: string) =>
  tokenize(text).map((token) =>
    token._tag === "Code"
      ? h.code(token.text)
      : token._tag === "Bold"
      ? h.strong(token.text)
      : token._tag === "Link"
      ? h.a.attrs({ href: token.href, target: "_blank", rel: "noreferrer" }).children(token.text)
      : h.span(token.text)
  )

export const Markdown = <M>(h: Html.H<M>, source: string) =>
  h.div.class("markdown").children(
    parse(source).map((block, index) => {
      switch (block._tag) {
        case "Heading":
          return (block.level <= 2 ? h.h3 : h.h4).key(String(index)).children(Inline(h, block.text))
        case "Paragraph":
          return h.p.key(String(index)).children(Inline(h, block.text))
        case "Code":
          return h.pre.key(String(index)).children(h.code(block.text))
        case "Quote":
          return h.blockquote.key(String(index)).children(Inline(h, block.text))
        case "Rule":
          return h.hr.key(String(index))
        case "List":
          return (block.ordered ? h.ol : h.ul).key(String(index)).class(block.items.some((it) => it.task !== null) && "tasks")
            .children(block.items.map((item, n) =>
              h.li.key(String(n)).class(item.task === true && "done").children(
                item.task !== null && h.span.class("box").attr("aria-hidden", "true").children(item.task ? "✓" : ""),
                h.span(Inline(h, item.text))
              )
            ))
      }
    })
  )
