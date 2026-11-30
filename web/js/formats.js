// Export writers (PDF layout, .docx, .fdx, Fountain, Markdown, text) and import converters
// (PDF / Word / Final Draft / text → Atelier chapters). Pure: the Mac side only reads files,
// draws the pages this lays out, and writes the bytes.

import * as SC from "./script.js"
import * as B from "./blocks.js"

/* ------------------------------------------------------------------ shared */

const isScriptCh = (c) => SC.isScript(c.text)
export const titleOf = (c) => c.file.replace(/\.md$/, "")
const stripMd = (s) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/(^|[^\w*])[*_](\S[^*_]*?)[*_](?=[^\w*]|$)/g, "$1$2")

/** A prose chapter as manuscript parts: its title, then paragraphs, headings and breaks. */
function proseParts(c) {
  const blocks = B.split(c.text).blocks.filter((b) => b.kind !== "time" && b.display.trim() !== "" || b.kind === "break")
  let title = titleOf(c)
  if (/^h[12]$/.test(blocks[0]?.kind)) title = blocks.shift().display.trim()
  const parts = blocks.map((b) => b.kind === "break" ? { kind: "break" } : /^h/.test(b.kind) ? { kind: "heading", text: stripMd(b.display) } : { kind: "para", text: stripMd(b.display).replace(/\s*\n\s*/g, " ").trim() })
  return { title, parts }
}

/** Word-wraps to `width` columns, keeping hard line breaks. */
export function wrap(text, width, indent = 0) {
  const out = []
  for (const para of String(text).split("\n")) {
    let line = out.length ? "" : " ".repeat(indent)
    for (let word of para.split(/ +/)) {
      while (word.length > width) { if (line.trim()) { out.push(line); line = "" } out.push(word.slice(0, width)); word = word.slice(width) }
      if (!line.trim()) line += word
      else if (line.length + 1 + word.length <= width) line += " " + word
      else { out.push(line); line = word }
    }
    out.push(line)
  }
  return out
}

/* ------------------------------------------------------------------ page layout (Courier 12: 10 columns and 6 rows to the inch) */

export const LETTER = { w: 85, h: 66 } // in columns and rows
export const A4 = { w: 83, h: 70 }
// [left column, width] from the page's left edge: industry screenplay margins
export const SP_COLS = { scene: [15, 60], action: [15, 60], shot: [15, 60], character: [37, 38], paren: [31, 26], dialogue: [25, 35], transition: [15, 60] }
const SP_TOP = 6, SP_ROWS = 54, SP_RIGHT = 75

/** Screenplay elements → pages of {col, row, text}, with (MORE)/(CONT'D) across page breaks. */
export function layoutScript(els, { firstPage = 1 } = {}) {
  const units = []
  for (let i = 0; i < els.length; i++) {
    const e = els[i]
    const text = e.type === "paren" ? `(${e.text.replace(/^\(|\)$/g, "")})` : ["scene", "character", "transition", "shot"].includes(e.type) ? e.text.toUpperCase() : e.text
    if (!text.trim()) continue
    const line = (t, type) => { const [col, w] = SP_COLS[type]; return wrap(t, w).map((s) => ({ col: type === "transition" ? SP_RIGHT - s.length : col, text: s })) }
    if (e.type === "character") {
      const u = { kind: "dialogue", cue: text, lines: line(text, "character"), before: 1 }
      while (els[i + 1] && ["paren", "dialogue"].includes(els[i + 1].type)) {
        const n = els[++i]
        u.lines.push(...line(n.type === "paren" ? `(${n.text.replace(/^\(|\)$/g, "")})` : n.text, n.type))
      }
      units.push(u)
    } else units.push({ kind: e.type, lines: line(text, e.type === "paren" || e.type === "dialogue" ? e.type : e.type), before: units.length && (e.type === "paren" || e.type === "dialogue") && units.at(-1).kind === "dialogue" ? 0 : 1, keepNext: e.type === "scene" || e.type === "shot" })
  }
  const pages = []
  let cur = [], row = 0
  const flush = () => { pages.push(cur); cur = []; row = 0 }
  const put = (lines) => { for (const l of lines) cur.push({ col: l.col, row: SP_TOP + row++, text: l.text }) }
  for (let i = 0; i < units.length; i++) {
    let u = units[i]
    for (;;) {
      const gap = row ? u.before : 0
      const next = units[i + 1]
      const keep = u.keepNext && next ? next.before + Math.min(2, next.lines.length) : 0
      if (row + gap + u.lines.length + keep <= SP_ROWS) { row += gap; put(u.lines); break }
      const avail = SP_ROWS - row - gap
      if (u.kind === "action" && avail >= 2 && u.lines.length - avail >= 2) {
        row += gap; put(u.lines.slice(0, avail)); flush(); u = { ...u, lines: u.lines.slice(avail), before: 0 }; continue
      }
      if (u.kind === "dialogue") {
        const k = avail - 1 // one row for (MORE)
        let cut = k
        while (cut > 1 && u.lines[cut - 1].col !== SP_COLS.dialogue[0]) cut-- // break after a dialogue line, not a cue or parenthetical
        if (cut >= 3 && u.lines.length - cut >= 2) {
          row += gap; put(u.lines.slice(0, cut)); put([{ col: SP_COLS.character[0], text: "(MORE)" }]); flush()
          u = { ...u, lines: [{ col: SP_COLS.character[0], text: `${u.cue.replace(/\s*\(CONT'D\)$/, "")} (CONT'D)` }, ...u.lines.slice(cut)], before: 0 }
          continue
        }
      }
      if (row === 0) { put(u.lines.slice(0, SP_ROWS)); u = { ...u, lines: u.lines.slice(SP_ROWS) }; flush(); if (!u.lines.length) break; continue } // taller than a page
      flush()
    }
  }
  if (cur.length || !pages.length) flush()
  return pages.map((lines, i) => {
    const n = firstPage + i
    return { size: LETTER, lines: n > 1 ? [{ col: SP_RIGHT - String(n).length - 1, row: 3, text: `${n}.` }, ...lines] : lines }
  })
}

const MS_LEFT = 10, MS_WIDTH = 62, MS_TOP = 6, MS_ROWS = 58 // A4, one-inch margins, double-spaced

/** Prose chapters → standard manuscript pages: title page, each chapter on a new page, running header. */
export function layoutManuscript(chapters, { title, author = "", words = 0, titlePage = true } = {}) {
  const pages = []
  const center = (t) => Math.max(MS_LEFT, MS_LEFT + Math.floor((MS_WIDTH - t.length) / 2))
  if (titlePage) {
    const about = `about ${(Math.round(words / 1000) * 1000 || words).toLocaleString("en-GB")} words`
    pages.push({ size: A4, lines: [author && { col: MS_LEFT, row: MS_TOP, text: author }, { col: MS_LEFT + MS_WIDTH - about.length, row: MS_TOP, text: about },
      { col: center(title.toUpperCase()), row: 28, text: title.toUpperCase() }, author && { col: center(`by ${author}`), row: 31, text: `by ${author}` }].filter(Boolean) })
  }
  let cur = null, row = 0
  const newPage = () => { cur = []; row = 0; pages.push({ size: A4, lines: cur }) }
  const add = (col, text) => { if (row >= MS_ROWS) newPage(); cur.push({ col, row: MS_TOP + row, text }); row += 2 }
  for (const c of chapters) {
    const { title: ct, parts } = proseParts(c)
    newPage()
    row = 18
    add(center(ct), ct)
    row += 2
    for (const p of parts) {
      if (p.kind === "break") add(center("#"), "#")
      else if (p.kind === "heading") add(center(p.text), p.text)
      else wrap(p.text, MS_WIDTH, 5).forEach((l) => add(MS_LEFT, l))
    }
  }
  if (cur) add(center("END"), "END")
  const surname = author.trim().split(/\s+/).at(-1) ?? ""
  return pages.map((p, i) => {
    if (titlePage && i === 0) return p
    const head = [surname, title.toUpperCase().slice(0, 30), String(titlePage ? i : i + 1)].filter(Boolean).join(" / ")
    return { ...p, lines: [{ col: MS_LEFT + MS_WIDTH - head.length, row: 3, text: head }, ...p.lines] }
  })
}

/** The book (or one chapter) as PDF pages: script chapters in screenplay format, prose as a manuscript. */
export function pdfPages(chapters, opts) {
  if (chapters.every(isScriptCh)) {
    const els = chapters.flatMap((c) => SC.parse(c.text))
    const title = { size: LETTER, lines: [{ col: 42 - Math.floor(opts.title.length / 2), row: 22, text: opts.title.toUpperCase() }, ...(opts.author ? [{ col: 42 - 4, row: 25, text: "written by" }, { col: 42 - Math.floor(opts.author.length / 2), row: 27, text: opts.author }] : [])] }
    return [title, ...layoutScript(els)]
  }
  // mixed: each run of chapters in its own form; shortcut: page numbers restart per screenplay run
  const out = []
  let first = true
  for (let i = 0; i < chapters.length;) {
    const script = isScriptCh(chapters[i])
    let j = i
    while (j < chapters.length && isScriptCh(chapters[j]) === script) j++
    const run = chapters.slice(i, j)
    out.push(...(script ? layoutScript(run.flatMap((c) => SC.parse(c.text))) : layoutManuscript(run, { ...opts, titlePage: first })))
    first = false
    i = j
  }
  return out
}

/** Pages → monospace text, one form feed between pages. */
export const pagesText = (pages) => pages.map((p) => {
  const rows = []
  for (const l of p.lines) rows[l.row] = (rows[l.row] ?? "").padEnd(l.col) + l.text
  return Array.from(rows, (r) => r ?? "").join("\n").replace(/^\n+/, "")
}).join("\n\f\n") + "\n"

/* ------------------------------------------------------------------ text writers */

export function toMarkdown(chapters) {
  return chapters.map((c) => {
    const t = SC.withoutMark(c.text).trim()
    return /^#{1,2} /.test(t) ? t : `# ${titleOf(c)}\n\n${t}`
  }).join("\n\n") + "\n"
}

export function toFountain(chapters, { title, author }) {
  const head = `Title: ${title}\n${author ? `Author: ${author}\n` : ""}\n`
  return head + chapters.map((c) => {
    if (isScriptCh(c)) return SC.withoutMark(c.text).trim()
    const { title: ct, parts } = proseParts(c)
    return `# ${ct}\n\n` + SC.serialize(parts.filter((p) => p.kind !== "break").map((p) => ({ type: "action", text: p.text }))).trim()
  }).join("\n\n") + "\n"
}

export function toText(chapters, opts) {
  return chapters.map((c) => {
    if (isScriptCh(c)) return pagesText(layoutScript(SC.parse(c.text)))
    const { title, parts } = proseParts(c)
    return [title.toUpperCase(), ...parts.map((p) => (p.kind === "break" ? "#" : p.text))].join("\n\n")
  }).join("\n\n\n") + "\n"
}

const xml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
const FDX_TYPE = { scene: "Scene Heading", action: "Action", character: "Character", paren: "Parenthetical", dialogue: "Dialogue", transition: "Transition", shot: "Shot" }

/** Final Draft XML. Prose chapters come in as Action paragraphs. */
export function toFdx(chapters, { title, author }) {
  const els = chapters.flatMap((c) => (isScriptCh(c) ? SC.parse(c.text) : proseParts(c).parts.filter((p) => p.kind === "para").map((p) => ({ type: "action", text: p.text }))))
  const para = (e) => {
    const t = e.type === "paren" ? `(${e.text.replace(/^\(|\)$/g, "")})` : ["scene", "character", "transition", "shot"].includes(e.type) ? e.text.toUpperCase() : e.text
    return `    <Paragraph Type="${FDX_TYPE[e.type]}"><Text>${xml(t)}</Text></Paragraph>`
  }
  const tp = [`      <Paragraph Alignment="Center" Type="Action"><Text>${xml(title.toUpperCase())}</Text></Paragraph>`, ...(author ? [`      <Paragraph Alignment="Center" Type="Action"><Text>written by</Text></Paragraph>`, `      <Paragraph Alignment="Center" Type="Action"><Text>${xml(author)}</Text></Paragraph>`] : [])]
  return `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\n<FinalDraft DocumentType="Script" Template="No" Version="5">\n  <Content>\n${els.map(para).join("\n")}\n  </Content>\n  <TitlePage>\n    <Content>\n${tp.join("\n")}\n    </Content>\n  </TitlePage>\n</FinalDraft>\n`
}

/* ------------------------------------------------------------------ .docx (a zip of WordprocessingML) */

const TW = 1440 // twips per inch
// screenplay paragraphs: [left indent, right indent] in inches inside a 1.5" / 1" margin
const DOCX_SP = { scene: [0, 0], action: [0, 0], shot: [0, 0], character: [2.2, 0], paren: [1.6, 1.9], dialogue: [1.0, 1.5], transition: [0, 0] }

export function docxParagraphs(chapters, { title, author }) {
  const ps = []
  const script = chapters.some(isScriptCh)
  ps.push({ text: title.toUpperCase(), align: "center", before: 3 * TW, font: script ? "Courier New" : "Times New Roman" })
  if (author) ps.push({ text: `by ${author}`, align: "center", before: 240, font: script ? "Courier New" : "Times New Roman" })
  for (const c of chapters) {
    if (isScriptCh(c)) {
      let first = true
      for (const e of SC.parse(c.text)) {
        const [l, r] = DOCX_SP[e.type]
        const t = e.type === "paren" ? `(${e.text.replace(/^\(|\)$/g, "")})` : ["scene", "character", "transition", "shot"].includes(e.type) ? e.text.toUpperCase() : e.text
        ps.push({ text: t, font: "Courier New", left: l * TW, right: r * TW, align: e.type === "transition" ? "right" : "left", before: e.type === "paren" || e.type === "dialogue" ? 0 : 240, pageBreak: first })
        first = false
      }
    } else {
      const { title: ct, parts } = proseParts(c)
      ps.push({ text: ct, align: "center", font: "Times New Roman", before: 2 * TW, pageBreak: true, line: 480 })
      for (const p of parts) ps.push(p.kind === "para" ? { text: p.text, font: "Times New Roman", firstLine: TW / 2, line: 480 } : { text: p.kind === "break" ? "#" : p.text, align: "center", font: "Times New Roman", line: 480 })
    }
  }
  return { paragraphs: ps, script }
}

export function toDocx(chapters, opts) {
  const { paragraphs, script } = docxParagraphs(chapters, opts)
  const p = (x) => `<w:p><w:pPr>${x.pageBreak ? "<w:pageBreakBefore/>" : ""}<w:spacing w:before="${x.before ?? 0}" w:after="0" w:line="${x.line ?? 240}" w:lineRule="auto"/><w:ind w:left="${Math.round(x.left ?? 0)}" w:right="${Math.round(x.right ?? 0)}" w:firstLine="${Math.round(x.firstLine ?? 0)}"/><w:jc w:val="${x.align ?? "left"}"/></w:pPr>`
    + x.text.split("\n").map((line, i) => `<w:r><w:rPr><w:rFonts w:ascii="${x.font}" w:hAnsi="${x.font}" w:cs="${x.font}"/><w:sz w:val="24"/></w:rPr>${i ? "<w:br/>" : ""}<w:t xml:space="preserve">${xml(line)}</w:t></w:r>`).join("") + `</w:p>`
  // shortcut: one section, so a mixed book uses Letter screenplay margins throughout
  const sect = script ? `<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="2160" w:header="720" w:footer="720" w:gutter="0"/>`
    : `<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>`
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.map(p).join("")}<w:sectPr>${sect}</w:sectPr></w:body></w:document>`
  return zip([
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ["word/document.xml", doc],
  ])
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })()
export const crc32 = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }

/** A stored (uncompressed) zip: [[name, string]] → bytes. */
export function zip(entries) {
  const enc = new TextEncoder()
  const parts = [], central = []
  let offset = 0
  for (const [name, content] of entries) {
    const n = enc.encode(name), data = enc.encode(content), crc = crc32(data)
    const l = new DataView(new ArrayBuffer(30)), c = new DataView(new ArrayBuffer(46))
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true); l.setUint16(8, 0, true)
    l.setUint32(14, crc, true); l.setUint32(18, data.length, true); l.setUint32(22, data.length, true); l.setUint16(26, n.length, true)
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true)
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, n.length, true); c.setUint32(42, offset, true)
    parts.push(new Uint8Array(l.buffer), n, data)
    central.push(new Uint8Array(c.buffer), n)
    offset += 30 + n.length + data.length
  }
  const size = central.reduce((s, x) => s + x.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, size, true); end.setUint32(16, offset, true)
  const all = [...parts, ...central, new Uint8Array(end.buffer)]
  const out = new Uint8Array(all.reduce((s, x) => s + x.length, 0))
  let at = 0
  for (const x of all) { out.set(x, at); at += x.length }
  return out
}

export const base64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s) }

/* ------------------------------------------------------------------ import */

const SCENE_RE = /^(INT|EXT|EST|INT\.?\/EXT|I\/E)[. ]/
const allCaps = (s) => /\p{L}/u.test(s) && s === s.toUpperCase()
const HEADING_RE = /^(chapter|kapitel|part|del|prologue|prolog|epilogue|epilog)\b/i
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0 }
const mode = (xs) => { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0 }
/** The action / body margin: the leftmost x that a real share of lines start at (dialogue can outnumber action). */
const baseX = (lines) => {
  const m = new Map()
  for (const l of lines) { const x = Math.round(l.x / 6) * 6; m.set(x, (m.get(x) ?? 0) + 1) }
  const common = [...m].filter(([, n]) => n >= lines.length * 0.05).map(([x]) => x)
  return common.length ? Math.min(...common) : mode([...m.keys()])
}
/** A blank line between two PDF lines: more than one and a half times the usual line spacing. */
export function markGaps(pages) {
  const lead = median(pages.flatMap((p) => p.slice(1).map((l, i) => l.y - p[i].y).filter((d) => d > 0))) || 14
  return pages.map((p) => p.map((l, i) => ({ ...l, gap: i > 0 && l.y - p[i - 1].y > lead * 1.5 })))
}

/** Lines with positions look like a screenplay: scene headings, and capitals cues set well in from the action margin. */
export function looksLikeScript(lines) {
  const base = baseX(lines)
  const scenes = lines.filter((l) => SCENE_RE.test(l.text.trim()) && Math.abs(l.x - base) < 30).length
  const cues = lines.filter((l) => allCaps(l.text.trim()) && l.text.trim().length < 40 && l.x - base > 1.5 * 72).length
  return scenes >= 2 && cues >= 3
}

/** Running heads and page numbers: first or last line of a page that is a bare number, or repeats on many pages. */
function dropFurniture(pages) {
  const key = (l) => l.text.trim().replace(/\d+/g, "#").toLowerCase()
  const counts = new Map()
  for (const p of pages) for (const l of [p[0], p.at(-1)]) if (l) counts.set(key(l), (counts.get(key(l)) ?? 0) + 1)
  const repeated = (l) => pages.length >= 4 && counts.get(key(l)) >= Math.max(3, pages.length / 2)
  return pages.map((p) => p.filter((l, i) => {
    const t = l.text.trim()
    if (!t || /^\(?(MORE|CONTINUED)\)?:?$/i.test(t) || /^CONTINUED:?(\s*\(\d+\))?$/i.test(t)) return false
    if ((i === 0 || i === p.length - 1) && (/^[-–]?\s*\d+\.?\s*[-–]?$/.test(t) || repeated(l))) return false
    return true
  }))
}

/** Positioned lines (PDF pages, or Word paragraphs) → screenplay elements. */
export function linesToScript(pages) {
  pages = dropFurniture(pages)
  if (pages.length > 1 && !pages[0].some((l) => SCENE_RE.test(l.text.trim()))) pages = pages.slice(1) // a title page
  const base = baseX(pages.flat())
  const els = []
  let last = null, lastCue = null
  for (const [pi, p] of pages.entries()) {
    p.forEach((l, li) => {
      const t = l.text.trim()
      const rel = (l.x - base) / 72
      let type
      if (t.startsWith("(") && rel > 0.8 && rel < 2.2) type = "paren"
      else if (allCaps(t) && rel >= 1.75 && rel < 3.4) type = "character"
      else if (rel >= 3.4 && allCaps(t)) type = "transition"
      else if (rel >= 0.6 && rel < 2.2) type = "dialogue"
      else if (SCENE_RE.test(t)) type = "scene"
      else if (allCaps(t) && /TO:$/.test(t)) type = "transition"
      else type = "action"
      const gap = !last || l.gap || li === 0 && type === "action"
      if (type === "character") {
        const name = t.replace(/\s*\(CONT'?D\)$/i, "").replace(/\s*\(.*$/, "")
        if (li === 0 && pi > 0 && lastCue === name && /CONT'?D/i.test(t) && last && (last.type === "dialogue" || last.type === "paren")) return // the same speech, carried over a page break
        lastCue = name
        els.push(last = { type, text: t })
        return
      }
      if (last && last.type === type && !gap && type !== "scene" && type !== "transition") { last.text += (last.text.endsWith("-") ? "" : " ") + t; return }
      if (last && type === "dialogue" && last.type === "dialogue" && li === 0) { last.text += " " + t; return } // speech running over the break
      if (type === "paren" && last?.type === "paren" && !last.text.endsWith(")")) { last.text += " " + t; return }
      els.push(last = { type, text: type === "paren" ? t.replace(/^\(|\)$/g, "") : t })
    })
  }
  for (const e of els) if (e.type === "paren") e.text = e.text.replace(/^\(|\)$/g, "")
  return els
}

/** Positioned lines → prose chapters: unwraps lines into paragraphs, finds chapter headings. */
export function linesToProse(pages, name) {
  pages = dropFurniture(pages)
  const all = pages.flat()
  const base = mode(all.map((l) => Math.round(l.x / 3) * 3))
  const size = median(all.map((l) => l.size || 12))
  const chapters = []
  let ch = null, para = null
  const startChapter = (title) => { ch = { title, paras: [] }; chapters.push(ch); para = null }
  for (const p of pages) p.forEach((l, i) => {
    const t = l.text.trim()
    const heading = (l.size || size) >= size * 1.25 && t.length < 80 || HEADING_RE.test(t) && t.length < 60
    if (heading) {
      if (ch && !ch.paras.length && !para) ch.title += " " + t
      else startChapter(t)
      return
    }
    if (!ch) startChapter(name)
    const gap = l.gap
    const indent = l.x - base > 8
    if (!para || gap || indent) { para = { text: t }; ch.paras.push(para); return }
    para.text = /\p{L}-$/u.test(para.text) && /^\p{Ll}/u.test(t) ? para.text.slice(0, -1) + t : para.text + " " + t
  })
  return chapters.filter((c) => c.paras.length).map((c) => ({ title: c.title, text: `# ${c.title}\n\n${c.paras.map((p) => p.text).join("\n\n")}\n` }))
}

/** Plain text → chapters; a Fountain-looking file becomes one script chapter. */
export function textToChapters(text, name, ext = "txt") {
  text = text.replace(/\r\n?/g, "\n")
  const lines = text.split("\n")
  const scenes = lines.filter((l) => SCENE_RE.test(l.trim()) || /^\.[A-Z]/.test(l)).length
  if (ext === "fountain" || (scenes >= 2 && SC.parse(text).filter((e) => e.type === "character").length >= 3)) {
    const body = text.replace(/^(?:[A-Za-z ]+:.*\n(?:[ \t]+.*\n)*)+\n/, "") // a Fountain title page
    return [{ title: name, text: SC.withMark(SC.serialize(SC.parse(body))) }]
  }
  if (ext === "md") {
    const parts = text.split(/\n(?=# )/).filter((p) => p.trim())
    return parts.map((p, i) => ({ title: p.match(/^# (.+)/)?.[1]?.trim() ?? (i ? `${name} ${i + 1}` : name), text: p.trim() + "\n" }))
  }
  const blocks = text.split(/\n[ \t]*\n+/).map((b) => b.trim()).filter(Boolean)
  const out = []
  let ch = null
  for (const b of blocks) {
    if ((HEADING_RE.test(b) || /^#{1,2} /.test(b)) && b.length < 80 && !b.includes("\n")) { ch = { title: b.replace(/^#+ /, ""), paras: [] }; out.push(ch); continue }
    if (!ch) { ch = { title: name, paras: [] }; out.push(ch) }
    ch.paras.push(b.replace(/\s*\n\s*/g, " "))
  }
  return out.filter((c) => c.paras.length).map((c) => ({ title: c.title, text: `# ${c.title}\n\n${c.paras.join("\n\n")}\n` }))
}

const FDX_IN = { "Scene Heading": "scene", Action: "action", Character: "character", Parenthetical: "paren", Dialogue: "dialogue", Transition: "transition", Shot: "shot", General: "action" }

/** What the Mac read from the file → [{title, text}] Atelier chapters. */
export function fromImport(raw) {
  const name = raw.name || "Imported"
  if (raw.kind === "fdx") {
    const els = raw.paras.filter((p) => p.text.trim()).map((p) => ({ type: FDX_IN[p.type] ?? "action", text: p.text.trim() }))
    return [{ title: name, text: SC.withMark(SC.serialize(els)) }]
  }
  if (raw.kind === "pdf" || raw.kind === "docx") {
    const pages = raw.kind === "pdf" ? markGaps(raw.pages) : [raw.paras.map((p, i) => ({ x: p.x ?? 0, y: i * 24, size: p.size, text: p.text, gap: true }))]
    const lines = pages.flat()
    if (!lines.some((l) => l.text.trim())) return []
    if (looksLikeScript(lines)) return [{ title: name, text: SC.withMark(SC.serialize(linesToScript(pages))) }]
    return linesToProse(pages, name)
  }
  return textToChapters(raw.text ?? "", name, raw.ext)
}

/** Safe, unique chapter file names for a new book. */
export function chapterFiles(chapters) {
  const used = new Set()
  return chapters.map((c, i) => {
    let base = (c.title || `Chapter ${i + 1}`).replace(/[\/:\\\s]+/g, " ").replace(/^[.\s]+/, "").trim().slice(0, 60) || `Chapter ${i + 1}`
    let file = `${base}.md`, n = 2
    while (used.has(file.toLowerCase())) file = `${base} ${n++}.md`
    used.add(file.toLowerCase())
    return { file, text: c.text }
  })
}
