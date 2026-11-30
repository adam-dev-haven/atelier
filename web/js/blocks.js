// Shows a Markdown chapter as clean manuscript blocks without changing a byte of it:
// each block keeps its original Markdown, and only a block you edit is rebuilt.

export function split(text) {
  const parts = text.split(/(\n[ \t]*\n+)/)
  const blocks = []
  const seps = []
  parts.forEach((p, i) => (i % 2 ? seps.push(p) : blocks.push(parse(p))))
  return { blocks, seps }
}

export function join({ blocks, seps }) {
  return blocks.map((b, i) => b.raw + (seps[i] ?? "")).join("")
}

export function parse(raw) {
  const t = raw.trim()
  if (t === "&nbsp;" || t === "---" || t === "***") return { raw, kind: "break", display: "" }
  const time = t.match(/^<!--\s*atelier:time\s+(.+?)\s*-->$/)
  if (time) return { raw, kind: "time", display: time[1] }
  const h = raw.match(/^(#{1,6})[ \t]+([^\n]*)$/)
  if (h) return { raw, kind: `h${h[1].length}`, display: h[2], prefix: h[1] + " " }
  const lines = raw.split("\n")
  if (lines.every((l) => l.startsWith(">"))) return { raw, kind: "quote", display: lines.map((l) => l.replace(/^>[ ]?/, "")).join("\n") }
  const fence = raw.match(/^(```[^\n]*)\n([\s\S]*?)\n?```[ \t]*$/)
  if (fence) return { raw, kind: "code", display: fence[2], open: fence[1] }
  return { raw, kind: "para", display: raw }
}

/** The Markdown for a block after its visible text changed. */
export function rebuild(block, display) {
  switch (block.kind) {
    case "break": return block.raw
    case "time": return timeMark(display)
    case "quote": return display.split("\n").map((l) => (l ? "> " + l : ">")).join("\n")
    case "code": return `${block.open}\n${display}\n\`\`\``
    case "para": return display
    default: return block.prefix + display.replace(/\n/g, " ")
  }
}

/** A story-time jump, stored as an HTML comment so the chapter stays clean Markdown. */
export const timeMark = (label) => `<!-- atelier:time ${label.replace(/--/g, "–")} -->`
