// Pure helpers for the ghost text, goals, the pomodoro and the mind map. No DOM, so tools/test.js can run them.

/* ---------------------------------------------------------------- ghost text */

/** Joins a suggestion onto the text it was asked for: one space after . , ; : ! ? and closing quotes, never two. */
export function joinGhost(base, raw) {
  if (!raw) return ""
  if (base === "" || /\s$/.test(base)) return raw.replace(/^[ \t]+/, "")
  const last = base.at(-1)
  // a straight quote after a space (or at the start) opens speech: the words follow it directly
  const opening = (last === '"' || last === "'") && /(^|\s)["']$/.test(base)
  if (!opening && /[.!?…,;:)\]”’"']/.test(last) && /^[^\s.,;:!?…)\]”’"'\-—–]/.test(raw)) return " " + raw
  return raw
}

/**
 * The ghost to show for the text as it stands now: the newest suggestion the author is still writing along with.
 * Each entry keeps the text it was asked for, so if they type a wrong word and delete it, the suggestion comes back.
 */
export function visibleGhost(entries, text) {
  for (const e of entries) {
    if (!text.startsWith(e.base)) continue
    const full = joinGhost(e.base, e.raw)
    const typed = text.slice(e.base.length)
    if (full.length > typed.length && full.toLowerCase().startsWith(typed.toLowerCase())) return { entry: e, rest: full.slice(typed.length) }
  }
  return { entry: null, rest: "" }
}

/* ---------------------------------------------------------------- goals */

export const DEFAULT_PREFS = {
  onboarded: false,
  goal: "finish", // finish | habit | explore
  planner: "both", // plotter | pantser | both
  dailyMode: "fixed", // fixed | deadline
  dailyWords: 500,
  author: "", // the name on exported title pages
  deadline: "", // YYYY-MM-DD, with dailyMode "deadline"
  totalWords: 90000, // used when the book has no length set
  writingDays: [1, 2, 3, 4, 5, 6, 0], // getDay() numbers that count
  ai: "live", // live | advice | off
  followDelay: 450, // ms of quiet mid-sentence before a suggestion
  adviceEvery: "paragraph", // sentence | paragraph
  fontSize: 17,
  pageWidth: 68, // ch
  lineHeight: 1.72,
  typewriter: false,
  spellcheck: true,
  showCounter: true,
  pomo: { work: 25, short: 5, long: 15, every: 4, autoStart: false, sound: true, volume: 0.5 },
}

export function mergePrefs(saved) {
  const p = { ...DEFAULT_PREFS, ...(saved ?? {}) }
  p.pomo = { ...DEFAULT_PREFS.pomo, ...(saved?.pomo ?? {}) }
  return p
}

/** Writing days left from `from` up to and including `deadline` (YYYY-MM-DD), counting only the chosen weekdays. */
export function daysLeft(deadline, writingDays, from = new Date()) {
  const end = new Date(deadline + "T00:00:00")
  if (isNaN(end)) return 0
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate())
  let n = 0
  for (; d <= end; d.setDate(d.getDate() + 1)) if (writingDays.includes(d.getDay())) n++
  return n
}

/**
 * Today's word goal. Fixed, or derived from what is left of the book over the writing days
 * left before the deadline, recomputed every day so a missed day spreads over the rest. `writtenBeforeToday` excludes today's words.
 */
export function dailyGoal(prefs, { target, writtenBeforeToday, from = new Date() } = {}) {
  if (prefs.dailyMode !== "deadline" || !prefs.deadline) return prefs.dailyWords
  const total = target || prefs.totalWords
  const left = Math.max(0, total - (writtenBeforeToday ?? 0))
  const days = daysLeft(prefs.deadline, prefs.writingDays, from)
  return days ? Math.ceil(left / days) : left
}

/* ---------------------------------------------------------------- pomodoro */

/** What comes after a phase ends. `done` counts finished focus blocks. */
export function nextPhase(phase, done, pomo) {
  if (phase !== "work") return { phase: "work", done }
  const d = done + 1
  return { phase: d % pomo.every === 0 ? "long" : "short", done: d }
}

export const phaseMinutes = (phase, pomo) => ({ work: pomo.work, short: pomo.short, long: pomo.long })[phase]

export function clock(ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return (h ? `${h}:${String(m).padStart(2, "0")}` : String(m)) + ":" + String(r).padStart(2, "0")
}

/* ---------------------------------------------------------------- mind map */

const cut = (s, n = 42) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s }

/** The book as a tree: inspiration summary, cast, arc, world and chapter memory. Empty branches are left out. */
export function mindmapTree({ name, inspire, characters, plot, world, ledger, chapters }) {
  const node = (label, children = [], full) => ({ label: cut(label), full: full ?? label, children })
  const ins = inspire ?? {}
  const yes = (ins.assumptions ?? []).filter((a) => a.answer === "yes")
  const story = [
    ins.summary && node("Premise", [], ins.summary.split(/(?<=[.!?])\s/)[0]),
    ...(ins.themes ?? []).map((t) => node("Theme: " + t, [], t)),
    ...(ins.open ?? []).map((q) => node("? " + q, [], q)),
  ].filter(Boolean)
  const cast = (characters ?? []).filter((c) => c.name?.trim()).map((c) => node(c.name, [
    c.role && node(c.role),
    c.sheet?.arcType && node("arc: " + c.sheet.arcType),
    c.wants && node("wants: " + c.wants, [], c.wants),
    c.hides && node("hides: " + c.hides, [], c.hides),
  ].filter(Boolean)))
  const arc = (plot ?? []).filter((p) => !p.suggested && p.text?.trim()).sort((a, b) => a.at - b.at).map((p) => node(`${p.at}% ${p.text}`, [], p.text))
  const kinds = { rule: "Rules", fact: "Facts", toward: "Toward", clue: "Clues" }
  const worldKids = Object.entries(kinds).map(([k, label]) => {
    const items = (world ?? []).filter((w) => w.type === k && w.active !== false && w.text?.trim())
    return items.length ? node(label, items.map((w) => node(w.text))) : null
  }).filter(Boolean)
  const chapterKids = (chapters ?? []).map((c) => ledger?.[c.file]?.summary && node(c.file.replace(/\.md$/, ""), [node(ledger[c.file].summary)])).filter(Boolean)
  return node(name || "The book", [
    story.length && node("Story", story),
    cast.length && node("Cast", cast),
    arc.length && node("Arc", arc),
    worldKids.length && node("World", worldKids),
    yes.length && node("You agreed", yes.map((a) => node(a.text))),
    chapterKids.length && node("Chapters", chapterKids),
  ].filter(Boolean))
}

/** Radial layout: every leaf gets an equal slice of the circle, parents sit at the middle of their leaves. */
export function layoutTree(root, radii = [0, 150, 300, 430]) {
  const leaves = (n) => (n.children.length ? n.children.reduce((s, c) => s + leaves(c), 0) : 1)
  const total = leaves(root) || 1
  const out = []
  const place = (n, depth, a0, a1, parent) => {
    const a = (a0 + a1) / 2
    const r = radii[Math.min(depth, radii.length - 1)] + Math.max(0, depth - radii.length + 1) * 120
    const p = { label: n.label, full: n.full, depth, angle: a, x: depth ? Math.cos(a) * r : 0, y: depth ? Math.sin(a) * r : 0, parent }
    out.push(p)
    let s = a0
    for (const c of n.children) { const w = ((a1 - a0) * leaves(c)) / leaves(n); place(c, depth + 1, s, s + w, p); s += w }
  }
  place(root, 0, -Math.PI / 2, Math.PI * 1.5, null)
  return out
}
