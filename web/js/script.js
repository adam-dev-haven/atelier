// Screenplay chapters: Fountain text in, elements out, and back without loss.
// A script chapter is a plain .md file whose first line is a Fountain comment (boneyard),
// so Fountain apps ignore the marker and the file stays plain text.

export const MARK = "/* atelier:script */"
export const TYPES = ["scene", "action", "character", "paren", "dialogue", "transition", "shot"]
export const LABEL = { scene: "Scene heading", action: "Action", character: "Character", paren: "Parenthetical", dialogue: "Dialogue", transition: "Transition", shot: "Shot" }

export const isScript = (text) => (text ?? "").startsWith(MARK)
export const withMark = (body) => `${MARK}\n\n${body.replace(/^\n+/, "")}`
export const withoutMark = (text) => (isScript(text) ? text.slice(MARK.length).replace(/^\n+/, "") : text)

// Final Draft's defaults: what Enter and Tab make next, and what Tab turns an empty element into.
export const ENTER = { scene: "action", action: "action", character: "dialogue", paren: "dialogue", dialogue: "action", transition: "scene", shot: "action" }
export const TAB = { scene: "action", action: "character", character: "paren", paren: "dialogue", dialogue: "paren", transition: "scene", shot: "action" }
export const EMPTY_TAB = { action: "character", character: "transition", transition: "scene", scene: "shot", shot: "action", dialogue: "paren", paren: "dialogue" }
export const EMPTY_SHIFT_TAB = { action: "shot", shot: "scene", scene: "transition", transition: "character", character: "action", dialogue: "character", paren: "dialogue" }

const SCENE_RE = /^(INT|EXT|EST|INT\.?\/EXT|I\/E)[. ]/i
const PREFIX_RE = /^(INT\.?\/EXT\.?|I\/E\.?|INT\.?|EXT\.?|EST\.?)\s*/i
const caps = (s) => /\p{L}/u.test(s) && s === s.toUpperCase()
const isCue = (s) => caps(s.replace(/\s*\([^)]*\)\s*$/, "")) && !/[.!?:]$/.test(s.trim()) // "CLARA (V.O.)"
const isTransition = (s) => caps(s) && /TO:$/.test(s.trim())
const isShot = (s) => caps(s) && s.length <= 60 && !/[.!?:]$/.test(s.trim()) // shortcut: a lone all-caps line reads as a shot (it looks the same on the page); Fountain has no shot element

/** One Fountain paragraph (lines between blank lines) → elements. */
function block(lines) {
  const first = lines[0]
  if (/^\.[^.]/.test(first) && lines.length === 1) return [{ type: "scene", text: first.slice(1).trim() }]
  if (SCENE_RE.test(first) && lines.length === 1) return [{ type: "scene", text: first.trim() }]
  if (/^>/.test(first) && !/<\s*$/.test(first) && lines.length === 1) return [{ type: "transition", text: first.slice(1).trim() }]
  if (lines.length === 1 && isTransition(first)) return [{ type: "transition", text: first.trim() }]
  if (/^@/.test(first) || (lines.length > 1 && isCue(first))) {
    const out = [{ type: "character", text: first.replace(/^@/, "").trim() }]
    for (const l of lines.slice(1)) {
      const p = l.trim().match(/^\((.*)\)$/)
      if (p) out.push({ type: "paren", text: p[1] })
      else if (out.at(-1).type === "dialogue") out.at(-1).text += "\n" + l
      else out.push({ type: "dialogue", text: l })
    }
    return out
  }
  if (/^!/.test(first)) return [{ type: "action", text: lines.join("\n").slice(1) }]
  if (lines.length === 1 && isShot(first)) return [{ type: "shot", text: first.trim() }]
  return [{ type: "action", text: lines.join("\n") }]
}

/** Fountain (with or without the marker) → [{type, text}]. */
export function parse(text) { // indentation is ignored, as in Fountain: a cue typed in the middle of the line is still a cue
  return withoutMark(text ?? "").replace(/\r\n?/g, "\n").split(/\n[ \t]*\n+/).filter((b) => b.trim()).flatMap((b) => block(b.replace(/^\n+|\n+$/g, "").split("\n").map((l) => l.replace(/^[ \t]+/, ""))))
}

const clean = (e) => (e.type === "paren" ? e.text.trim().replace(/^\(|\)$/g, "") : e.type === "dialogue" ? e.text.replace(/\n\s*\n+/g, "\n") : e.type === "action" ? e.text : e.text.trim())
const same = (a, b) => a.length === b.length && a.every((x, i) => x.type === b[i].type && x.text === b[i].text)

/** Elements → Fountain body (no marker). Forces a type with Fountain's marks only when it would otherwise read back wrong. */
export function serialize(els) {
  const blocks = []
  let group = null // a character cue with its parentheticals and dialogue: one Fountain paragraph
  for (const raw of els) {
    const e = { type: raw.type, text: clean(raw) }
    if (!e.text.trim()) continue
    const up = ["scene", "character", "transition", "shot"].includes(e.type) ? e.text.toUpperCase() : e.text
    if ((e.type === "paren" || e.type === "dialogue") && group) {
      group.lines.push(e.type === "paren" ? `(${up})` : up); group.els.push({ type: e.type, text: up })
      continue
    }
    if (group) { blocks.push(groupText(group)); group = null }
    if (e.type === "character") { group = { cue: up, lines: [], els: [{ type: "character", text: up }] }; continue }
    const want = [{ type: e.type === "paren" || e.type === "dialogue" ? "action" : e.type, text: e.type === "paren" ? `(${up})` : up }]
    let t = want[0].type === "action" ? want[0].text : up
    if (!same(block(t.split("\n")), want)) t = { scene: "." + up, transition: "> " + up, action: "!" + t, shot: "!" + up }[want[0].type]
    blocks.push(t)
  }
  if (group) blocks.push(groupText(group))
  return blocks.join("\n\n") + (blocks.length ? "\n" : "")
}

function groupText(g) {
  const plain = [g.cue, ...g.lines]
  return (same(block(plain), g.els) ? "" : "@") + plain.join("\n")
}

/** Text that is already a screenplay (a scene heading and a speaker), whether or not it carries the marker. */
export function looksLikeFountain(text) {
  const els = parse(text)
  return els.some((e) => e.type === "scene") && els.some((e) => e.type === "character")
}

/* ------------------------------------------------------------------ autocomplete */

export const SCENE_PREFIXES = ["INT. ", "EXT. ", "INT./EXT. ", "EST. "]
export const TIMES = ["DAY", "NIGHT", "MORNING", "EVENING", "CONTINUOUS", "LATER", "MOMENTS LATER"]
export const TRANSITIONS = ["CUT TO:", "FADE IN:", "FADE OUT.", "DISSOLVE TO:", "SMASH CUT TO:", "MATCH CUT TO:", "FADE TO BLACK."]

/** Names and locations already in the script, most used first. */
export function known(els, extraNames = []) {
  const count = (arr) => [...arr.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]).map(([x]) => x)
  const names = count(els.filter((e) => e.type === "character").map((e) => e.text.toUpperCase().replace(/\s*\(.*$/, "").trim()).filter(Boolean))
  for (const n of extraNames) { const u = n.toUpperCase().trim(); if (u && !names.includes(u)) names.push(u) }
  const locations = count(els.filter((e) => e.type === "scene").map((e) => e.text.toUpperCase().replace(PREFIX_RE, "").split(" - ")[0].trim()).filter(Boolean))
  return { names, locations }
}

/** The rest of what's being typed, or "". A trailing space means the element isn't finished yet. */
export function complete(type, text, { names = [], locations = [] } = {}) {
  const t = text.toUpperCase()
  if (!t.trim()) return ""
  const pick = (opts, typed) => { const m = opts.find((o) => o.startsWith(typed) && o !== typed); return m ? m.slice(typed.length) : "" }
  if (type === "character") return pick(names, t)
  if (type === "transition") return pick(TRANSITIONS, t)
  if (type !== "scene") return ""
  const pre = SCENE_PREFIXES.find((p) => t.startsWith(p))
  if (!pre) return pick(SCENE_PREFIXES, t)
  const rest = t.slice(pre.length)
  const dash = rest.lastIndexOf(" - ")
  if (dash >= 0) return pick(TIMES, rest.slice(dash + 3))
  return rest ? pick(locations.map((l) => l + " - "), rest) : ""
}
