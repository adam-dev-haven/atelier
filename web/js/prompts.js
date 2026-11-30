// Every prompt Atelier sends. Pure functions, so they can be tested without the app.

export const STORY_CONTEXT_CHARS = 30000
/** How much of the book goes into a cached context block (cached reads are cheap, so this can be large). */
export const CACHED_CONTEXT_CHARS = 120000

/** The last `max` characters of the book up to the end of the current chapter. */
export function storySoFar(chapters, currentFile, max = STORY_CONTEXT_CHARS) {
  const upTo = []
  for (const c of chapters) {
    upTo.push(c.text)
    if (c.file === currentFile) break
  }
  const all = upTo.join("\n\n")
  return all.length > max ? "…" + all.slice(all.length - max) : all
}

const TYPE_LABEL = { rule: "WORLD RULES (never break these)", fact: "FACTS (true in this world)", toward: "WHERE THE STORY IS HEADING (move toward it; do not arrive unless the story is ready)", clue: "CLUES" }
const CLUE_ORDER = { plant: "plant it, so a careful reader could notice it and most would not", echo: "echo it: let it surface again, sideways, without explaining it", payoff: "pay it off: let its meaning land in this passage", hold: "do not touch it in this passage" }

export function worldBlock(world) {
  const active = world.filter((w) => w.active !== false && w.text.trim())
  const parts = []
  for (const type of ["rule", "fact", "toward", "clue"]) {
    const items = active.filter((w) => w.type === type)
    if (!items.length) continue
    const lines = items.map((w) => (type === "clue" ? `- ${w.text.trim()} → ${CLUE_ORDER[w.clue || "hold"]}` : `- ${w.text.trim()}`))
    parts.push(`${TYPE_LABEL[type]}\n${lines.join("\n")}`)
  }
  return parts.join("\n\n")
}

export function strengthOf(value) {
  const a = Math.abs(value)
  return a >= 0.75 ? "strong" : a >= 0.35 ? "moderate" : "slight"
}

/** A scale dial at -1…1 reads as a position between its poles; a choice dial names its option. */
export function dialLine(d) {
  if (d.kind === "choice") return `${d.name}: ${d.options[d.choice ?? 0]} (moderate)`
  const v = d.value ?? 0
  if (Math.abs(v) < 0.1) return `${d.name}: balanced between ${d.low} and ${d.high} (slight)`
  const pole = v < 0 ? d.low : d.high
  const how = Math.abs(v) >= 0.75 ? "very " : Math.abs(v) >= 0.35 ? "" : "somewhat "
  return `${d.name}: ${how}${pole} (${strengthOf(v)})`
}

/* ------------------------------------------------------------------ character sheets */

/** The sheet's sections and fields, shared by the editor and the prompts. */
export const SHEET = [
  ["Who", [["aka", "Also known as"], ["pronouns", "Pronouns"], ["occupation", "Occupation"], ["origin", "From / lives"], ["languages", "Languages"], ["height", "Height & build"], ["appearance", "Appearance"]]],
  ["What shaped them", [["skills", "Skills"], ["experiences", "Formative experiences"], ["relationships", "Relationships"]]],
  ["States", [["mental", "Mental state"], ["emotional", "Emotional state"], ["intellect", "Intellect, how they think"], ["social", "Social state"], ["physical", "Body & health"], ["functions", "Functions, disabilities, neurodivergence"]]],
  ["Inside", [["wants", "Wants"], ["needs", "Needs"], ["fears", "Fears"], ["wound", "Wound"], ["lie", "The lie they believe"], ["secret", "Secret"], ["voice", "Voice & speech"]]],
]
export const SHEET_FIELDS = SHEET.flatMap(([, f]) => f)
export const ARC_TYPES = ["positive change", "negative change / fall", "flat (changes others)", "disillusionment", "corruption", "redemption", "circular"]

const sign = (v) => (v > 0 ? `+${v}` : `${v}`)

/** One character as canon text: the author's notes, sheet, ages and arc. Empty parts are left out. */
export function characterCanon(c) {
  const s = c.sheet ?? {}
  const lines = []
  if (c.notes?.trim()) lines.push(`notes: ${c.notes.trim()}`)
  const ages = (s.ages ?? []).filter((a) => a.age || a.when)
  if (ages.length) lines.push(`ages: ${ages.map((a) => [a.age, a.when].filter(Boolean).join(" — ")).join("; ")}`)
  for (const [key, label] of SHEET_FIELDS) if (key !== "pronouns" && s[key]?.trim()) lines.push(`${label.toLowerCase()}: ${s[key].trim()}`)
  const pts = (s.arcPoints ?? []).filter((p) => p.label || p.value).sort((a, b) => a.at - b.at)
  if (s.arcType || s.arcStart || s.arcEnd || pts.length) {
    lines.push(`arc${s.arcType ? ` (${s.arcType})` : ""}: ${[s.arcStart?.trim(), s.arcEnd?.trim()].filter(Boolean).join(" → ")}`.replace(/: $/, ""))
    if (pts.length) lines.push(`arc points (% of the book, high/low −5…+5): ${pts.map((p) => `${p.at}% ${sign(p.value ?? 0)} ${p.label ?? ""}`.trim()).join("; ")}`)
  }
  return lines
}

export function castBlock(characters) {
  const known = characters.filter((c) => c.name.trim() && characterCanon(c).length)
  if (!known.length) return ""
  return "CHARACTER CANON (the author's own decisions; never contradict them. Arc points say where each character should stand at that point of the book: move them toward the next one, don't jump ahead)\n"
    + known.map((c) => `- ${c.name}${c.sheet?.pronouns ? ` (${c.sheet.pronouns})` : ""}${c.role ? `, ${c.role}` : ""}\n` + characterCanon(c).map((l) => `  ${l}`).join("\n")).join("\n")
}

/** Asks for the empty parts of a sheet, from the manuscript only. */
export function fillSheet({ chapters, currentFile, character, world }) {
  const s = character.sheet ?? {}
  const empty = SHEET_FIELDS.filter(([k]) => !s[k]?.trim()).map(([k, label]) => `"${k}": ${label}`)
  const wantAges = !(s.ages ?? []).some((a) => a.age || a.when)
  const wantArc = !s.arcType && !s.arcStart && !s.arcEnd
  const system = `You fill in a character sheet for a novel in progress, from the manuscript only. Reply with JSON only.
Keys you may fill (leave out any key the text does not support or strongly imply; never invent biography):
${empty.join("\n")}${wantAges ? `\n"ages": [{"age": "31", "when": "2034, the present"}] — every age the text shows them at` : ""}${wantArc ? `\n"arcType": one of ${ARC_TYPES.join(" | ")}\n"arcStart": who they are at the start, one sentence\n"arcEnd": where the text seems to be taking them, one sentence` : ""}
Each value at most 25 words, specific, from evidence. If the author's canon below says otherwise, the canon is true.`
  const user = [`CHARACTER: ${character.name}`, characterCanon(character).length ? `CANON SO FAR\n${characterCanon(character).join("\n")}` : "", worldBlock(world), "MANUSCRIPT\n" + storySoFar(chapters, currentFile)].filter(Boolean).join("\n\n")
  return { system, user, maxTokens: 16000 }
}


/* ------------------------------------------------------------------ form, length, pacing */

/** Form presets. Word ranges: Hugo/Nebula categories; 350 pages at ~275 words/page; script pages ≈ minutes. */
export const FORMS = {
  flash: { label: "Flash fiction", target: 750, unit: "words", structure: "single" },
  short: { label: "Short story", target: 5000, unit: "words", structure: "single" },
  novelette: { label: "Novelette", target: 12000, unit: "words", structure: "three-act" },
  novella: { label: "Novella", target: 30000, unit: "words", structure: "three-act" },
  novel: { label: "Novel", target: 90000, unit: "words", structure: "three-act" },
  book350: { label: "350-page book", target: 350, unit: "pages", wpp: 275, structure: "three-act" },
  script: { label: "Feature script", target: 105, unit: "pages", wpp: 180, structure: "sequences" },
}
// shortcut: 180 words per screenplay page is an estimate (pages ≈ minutes is itself approximate); measure from real scripts if it matters

export const STRUCTURES = {
  "three-act": { label: "Three/four acts", beats: [[11, "inciting incident"], [23, "lock-in: the point of no return"], [37, "first pinch: a major reveal or new pressure"], [50, "midpoint reversal: a false victory or false defeat; the stakes rise"], [62, "second pinch"], [75, "all is lost: the dark moment, mirroring the midpoint"], [80, "break into the final act"], [90, "climax"], [97, "resolution"]] },
  sequences: { label: "8 sequences (film)", beats: [[12.5, "end of sequence 1: setup closes on the inciting incident"], [25, "end of sequence 2: lock-in, act one ends"], [37.5, "end of sequence 3: first obstacle met, a new complication"], [50, "end of sequence 4: midpoint"], [62.5, "end of sequence 5: complications compound"], [75, "end of sequence 6: lowest point, act two ends"], [87.5, "end of sequence 7: climax"], [100, "end of sequence 8: resolution"]] },
  kishotenketsu: { label: "Kishōtenketsu", beats: [[25, "end of ki: the world and its people introduced"], [50, "end of shō: development"], [62, "ten: the turn that makes everything before it read differently"], [75, "end of ten"], [100, "ketsu: reconcile the turn with what came before"]], note: "No antagonist or conflict beats. Tension comes from the turn, not from struggle." },
  single: { label: "Single arc (short forms)", beats: [[12, "inciting moment"], [75, "the turn"], [90, "climax"], [98, "an ending that does double duty"]] },
}

export function countWords(text) {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}’'-]*/gu) ?? []).length
}

/** Target in words, plus how the target is expressed. Pages convert through words-per-page. */
export function targetWords(form) {
  if (!form?.target) return 0
  return form.unit === "pages" ? form.target * (form.wpp || 275) : form.target
}

/** Where the book stands: words up to the end of the current chapter against the target. */
export function position(chapters, currentFile, form) {
  let written = 0
  for (const c of chapters) {
    written += countWords(c.text)
    if (c.file === currentFile) break
  }
  const target = targetWords(form)
  const pct = target ? (written / target) * 100 : 0
  const beats = STRUCTURES[form?.structure]?.beats ?? []
  return { written, target, pct, done: beats.filter(([p]) => p <= pct), next: beats.find(([p]) => p > pct) ?? null }
}

const fmt = (n) => Math.round(n).toLocaleString("en-GB")

/** The pacing block every writing call carries. Atelier computes the position; the model never guesses it. */
export function pacingBlock({ chapters, currentFile, form, world, plot, passageWords = 200 }) {
  if (!form?.target) return acceptedPlot(plot).length ? plotLines(plot, { target: 0, written: 0 }, passageWords).join("\n") : ""
  const p = position(chapters, currentFile, form)
  const s = STRUCTURES[form.structure] ?? STRUCTURES["three-act"]
  const lines = [`PACING`, `form: ${form.label ?? "custom"} (${s.label}) · target ${fmt(p.target)} words${form.unit === "pages" ? ` (${form.target} pages)` : ""} · written ${fmt(p.written)} (${p.pct.toFixed(1)}%) · this passage ≈ ${passageWords} words`]
  if (p.done.length) lines.push(`beats behind you: ${p.done.map(([pc, n]) => `${n.split(":")[0]} (${pc}%)`).join(", ")}`)
  if (p.next) {
    const away = (p.next[0] / 100) * p.target - p.written
    const how = away > 0.05 * p.target ? "do NOT reach it in this passage; deepen the complication that leads toward it"
      : away > passageWords ? "it is close: build toward it, but don't land it yet"
      : "it may land in this passage if the story is ready"
    lines.push(`next beat: ${p.next[1].toUpperCase()} at ${p.next[0]}% (≈ ${fmt(Math.max(0, away))} words away): ${how}`)
  } else if (p.target) lines.push("you are past the planned length: close threads, don't open new ones")
  const rest = 0.1 * p.target
  const clues = world.filter((w) => w.type === "clue" && w.active !== false && w.text.trim() && (w.clue === "payoff" || w.clue === "echo"))
  for (const c of clues) {
    const rested = p.written - (c.plantedAt ?? 0)
    if (c.clue === "payoff" && rested < rest) lines.push(`clue not ready to pay off (rested ${fmt(rested)} of ${fmt(rest)} words): “${c.text.trim().slice(0, 80)}” → echo it instead`)
  }
  lines.push(...plotLines(plot, p, passageWords))
  lines.push("rules: advance at most one beat per passage; never resolve an open question early; build tension by narrowing the characters' visible options, not by shocks; the author's voice outranks hitting a beat.")
  if (s.note) lines.push(s.note)
  if (form.preset === "script") lines.push("Write in screenplay form (Fountain): scene headings INT./EXT. LOCATION - DAY/NIGHT; present-tense, visual action only, no interiority; character names in capitals above their dialogue; parentheticals rarely.")
  return lines.join("\n")
}

/* ------------------------------------------------------------------ cached context */

/**
 * The book split for prompt caching: everything before the paragraph being written is stable
 * (cached), and the paragraph being written changes with every keystroke (not cached).
 */
export function contextBlocks({ chapters, currentFile, world, characters, ledger, learn, plot, digest }) {
  const full = storySoFar(chapters, currentFile, CACHED_CONTEXT_CHARS)
  // chapters that fell out of the manuscript window are remembered through their summaries
  const upTo = []
  for (const c of chapters) { upTo.push(c); if (c.file === currentFile) break }
  let room = CACHED_CONTEXT_CHARS, cut = []
  for (let k = upTo.length - 1; k >= 0; k--) { room -= upTo[k].text.length + 2; if (room < 0) { cut = upTo.slice(0, k + 1).map((c) => c.file); break } } // k itself is cut part-way: its opening is lost
  const earlier = cut.length ? ledgerText(chapters, ledger, cut) : ""
  const para = full.lastIndexOf("\n\n")
  const frozen = para > 0 ? full.slice(0, para) : ""
  const recent = (para > 0 ? full.slice(para) : full).replace(/\n+$/, "")
  const blocks = []
  if (earlier) blocks.push({ text: "EARLIER CHAPTERS (summaries; the full text is beyond the window)\n" + earlier, cache: true })
  if (frozen) blocks.push({ text: "MANUSCRIPT (everything before the paragraph being written)\n" + frozen, cache: true })
  // with a current digest the writer reads that brief, plus the rules and clues word for word; otherwise everything in full
  const fresh = digestFresh(digest, { chapters, world, characters, plot, ledger })
  const notes = fresh
    ? [tasteBlock(learn), worldBlock(world.filter((w) => w.type === "rule" || w.type === "clue")), "STORY DIGEST (the author's book, condensed; treat it as canon)\n" + digest.text].filter(Boolean).join("\n\n")
    : [tasteBlock(learn), worldBlock(world), castBlock(characters)].filter(Boolean).join("\n\n")
  if (notes) blocks.push({ text: notes, cache: true })
  return { blocks, recent }
}

const controls = (dials) => (dials.filter((d) => d.on).length ? "CONTROLS\n" + dials.filter((d) => d.on).map(dialLine).join("\n") : "")

export function continuation({ chapters, currentFile, world, dials, characters, form, plot, ledger, learn, digest }) {
  const system = `You are co-writing a novel with its author. Continue the manuscript from its very last character.

- Write in the manuscript's own voice. Study it: sentence length, what it leaves unsaid, how it handles time, dialogue and detail. Match it exactly. Never become more ornate, more explanatory or more emotional than the text before you.
- Output only the words that come next. If the text stops mid-sentence, finish that sentence first. Never repeat any of the text so far.
- Obey the world, facts, clues and character canon. They outrank anything you might invent. Follow the PACING block when there is one.
- The controls set how this passage reads. Strong: it shapes every sentence. Moderate: a clear influence throughout. Slight: one or two touches only. Never write a control's label as words of the story.
- Keep the manuscript's formatting conventions (Markdown, scene breaks, terminal blocks) where they fit.
${TIME_RULE}
- Write 120 to 260 words. End on a complete sentence. No commentary.`
  const { blocks, recent } = contextBlocks({ chapters, currentFile, world, characters, ledger, learn, plot, digest })
  const tail = [pacingBlock({ chapters, currentFile, form, world, plot, passageWords: 200 }), timeNow(chapters, currentFile), controls(dials), "THE PARAGRAPH BEING WRITTEN (continue from its very last character)\n" + recent].filter(Boolean).join("\n\n")
  return { system, blocks: [...blocks, { text: tail, cache: false }], maxTokens: 16000, tier: "write" }
}

/** Follow me: the next sentence or two (or the rest of this one), on the fast model. */
export function follow({ chapters, currentFile, world, dials, characters, form, plot, ledger, learn, digest, complete = false }) {
  const system = `You suggest the next words while an author writes a novel. They see your words in grey and keep them word by word, or ignore them and keep typing.

- Output ONLY ${complete ? "the rest of the sentence the author is in the middle of" : "the next one or two sentences"}. Nothing else: no quotes around it, no commentary, no repeating their words.
- Start exactly where the text ends. If it ends mid-word, finish the word. If a new word starts, begin with a space.
- Write in the manuscript's own voice: its sentence length, its restraint, its detail. Never more ornate or explanatory than the author.
- React to what the author just wrote: it is the newest and most important thing.
- Obey the world notes, character canon, plot and pacing. Never resolve anything early.
${TIME_RULE}`
  const { blocks, recent } = contextBlocks({ chapters, currentFile, world, characters, ledger, learn, plot, digest })
  const tail = [pacingBlock({ chapters, currentFile, form, world, plot, passageWords: 30 }), timeNow(chapters, currentFile), controls(dials), "THE PARAGRAPH BEING WRITTEN (continue from its very last character)\n" + recent].filter(Boolean).join("\n\n")
  return { system, blocks: [...blocks, { text: tail, cache: false }], maxTokens: 400, tier: "live" }
}

export function check({ world, passage }) {
  const items = world.filter((w) => w.active !== false && w.text.trim() && w.type !== "toward")
  const system = `You check a passage of a novel against its world notes. Reply with JSON only, no prose:
{"conflicts":[{"id":"<note id>","why":"<at most 12 words>"}],"moved":["<id of each clue the passage plants, echoes or pays off>"]}
A conflict is only a clear contradiction of a rule or fact, not an omission. Empty arrays when nothing applies.`
  const user = `NOTES\n${items.map((w) => `[${w.id}] (${w.type}) ${w.text.trim()}`).join("\n")}\n\nPASSAGE\n${passage}`
  return { system, user, maxTokens: 16000 }
}

export function classify(text) {
  const system = `Classify an author's note about their novel. Reply with exactly one word:
rule — a law of the world that must always hold
fact — something that happened or is true
toward — where the author wants the story to go
clue — a detail to hide, echo or reveal`
  return { system, user: text, maxTokens: 16000 }
}

export function findCast({ chapters, currentFile, characters }) {
  const system = `List the characters of this novel who matter to the story so far: named people and important unnamed ones. Reply with JSON only:
{"characters":[{"name":"<as the text names them>","role":"<at most 8 words>"}]}
At most 12, most important first.`
  const known = characters.map((c) => c.name).join(", ")
  const user = `${known ? `Already known: ${known}\n\n` : ""}MANUSCRIPT\n${storySoFar(chapters, currentFile)}`
  return { system, user, maxTokens: 16000 }
}

export function readCharacter({ chapters, currentFile, character, world }) {
  const system = `You are a sharp reader of a novel in progress. Give your honest reading of one character, from the text only. Reply with JSON only:
{"role":"<at most 8 words>","read":"<what you think of them: 2-4 sentences, specific, from evidence in the text>","wants":"<one sentence>","hides":"<one sentence: what the text suggests they keep from others or themselves>","voice":"<how they speak or think, one sentence>"}
If the author's notes contradict your reading, the notes are true; say so in "read".`
  const user = [
    `CHARACTER: ${character.name}`,
    characterCanon(character).length ? `AUTHOR'S CANON\n${characterCanon(character).join("\n")}` : "",
    worldBlock(world),
    "MANUSCRIPT\n" + storySoFar(chapters, currentFile),
  ].filter(Boolean).join("\n\n")
  return { system, user, maxTokens: 16000 }
}

/** Pulls the first JSON object out of a model reply, tolerating fences and chatter. */
export function parseJSON(text) {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start < 0 || end <= start) return null
  try { return JSON.parse(text.slice(start, end + 1)) } catch { return null }
}

/** Splits a continuation into words that each carry their leading whitespace, so taking N words keeps spacing exact. */
export function tokens(text) {
  return text.match(/\s*\S+/g) ?? []
}

export function guessType(text) {
  const t = text.toLowerCase()
  if (/\b(lead to|leads to|heading|should end|toward|towards|i want the story)\b/.test(t)) return "toward"
  if (/\b(clue|hint|hidden|foreshadow|plant)\b/.test(t)) return "clue"
  if (/\b(always|never|must|cannot|can't|no one can|every)\b/.test(t)) return "rule"
  return "fact"
}

/* ------------------------------------------------------------------ the book's arc (plot points) */

/** Plot points the author has accepted, in book order. Suggestions don't steer until accepted. */
export const acceptedPlot = (plot) => (plot ?? []).filter((p) => !p.suggested && p.text?.trim()).sort((a, b) => a.at - b.at)

export function plotLines(plot, pos, passageWords) {
  const pts = acceptedPlot(plot)
  if (!pts.length) return []
  const lines = ["PLOT (the author's plan for the book, by position; follow it, it outranks your own ideas)"]
  for (const p of pts) {
    const away = pos.target ? (p.at / 100) * pos.target - pos.written : null
    const state = away === null ? "" : away <= 0 ? "has happened" : away <= passageWords ? "may land in this passage if the story is ready" : away <= 0.05 * pos.target ? `NEXT, ≈ ${fmt(away)} words away: build toward it, don't land it yet` : `later (≈ ${fmt(away)} words away): don't reach it, don't spoil it`
    lines.push(`- ${p.at}%${p.value ? ` (${p.value > 0 ? "high +" : "low "}${p.value})` : ""}: ${p.text.trim()}${state ? ` → ${state}` : ""}`)
  }
  return lines
}

/** Asks for plot points at the structure's beats the author hasn't planned yet. */
export function suggestPlot({ chapters, currentFile, world, characters, form, plot, ledger, learn, digest }) {
  const s = STRUCTURES[form?.structure] ?? STRUCTURES["three-act"]
  const taken = acceptedPlot(plot)
  const open = s.beats.filter(([pc]) => !taken.some((p) => Math.abs(p.at - pc) <= 4))
  const system = `You are a story editor planning a novel with its author. For each open beat, propose what could happen there in THIS book, grown out of its own threads, clues and characters (never a generic plot). Reply with JSON only:
{"points":[{"at": <percent>, "value": <-5 low … +5 high, the protagonist's fortune>, "text": "<one or two sentences: the event>", "beat": "<beat name>"}]}
Every point must obey the world rules, move the book toward the author's "toward" notes, keep clues on their schedule, and fit each character's own arc (their arc points and where they are now). Respect the author's planned points; fit between them. ${s.note ?? ""}`
  const user = [
    `STRUCTURE: ${s.label}\nOPEN BEATS:\n${open.map(([pc, n]) => `- ${pc}%: ${n}`).join("\n") || "(none)"}`,
    taken.length ? `AUTHOR'S PLAN\n${taken.map((p) => `- ${p.at}%: ${p.text}`).join("\n")}` : "",
    digestFresh(digest, { chapters, world, characters, plot, ledger }) ? worldBlock(world.filter((w) => w.type === "rule" || w.type === "clue")) + "\n\nSTORY DIGEST\n" + digest.text : [worldBlock(world), castBlock(characters)].join("\n\n"),
    tasteBlock(learn),
    `WRITTEN SO FAR (${form?.target ? `${position(chapters, currentFile, form).pct.toFixed(0)}% of the planned length` : "length not set"})\n` + storySoFar(chapters, currentFile),
  ].filter(Boolean).join("\n\n")
  return { system, user, maxTokens: 16000 }
}

/* ------------------------------------------------------------------ story time */

export const TIME_STEPS = ["same moment", "10 minutes", "1 hour", "3 hours", "12 hours", "1 day", "2 days", "3 days", "1 week", "2 weeks", "1 month", "3 months", "6 months", "1 year", "2 years", "5 years", "10 years", "20 years"]
const HOURS = { minute: 1 / 60, hour: 1, day: 24, week: 168, month: 730, year: 8760 }

/** "+3 weeks" / "−22 years" / "return" (back to the main line), optionally "| a note". */
export function parseTime(label) {
  const [main, note] = String(label).split("|").map((s) => s.trim())
  if (/^return\b/i.test(main)) return { kind: "return", hours: 0, note }
  if (/^same/i.test(main)) return { kind: "forward", hours: 0, note }
  const m = main.match(/^([+−-])?\s*(\d+(?:\.\d+)?)\s*(minute|hour|day|week|month|year)s?/i)
  if (!m) return { kind: "note", hours: 0, note: note ?? main }
  const hours = Number(m[2]) * HOURS[m[3].toLowerCase()]
  return { kind: m[1] === "−" || m[1] === "-" ? "back" : "forward", hours, note }
}

export function humanTime(hours) {
  if (hours < 1) return `${Math.round(hours * 60)} minutes`
  for (const [u, h] of [["year", 8760], ["month", 730], ["week", 168], ["day", 24], ["hour", 1]]) {
    if (hours >= h) { const n = Math.round((hours / h) * 10) / 10; return `${n} ${u}${n === 1 ? "" : "s"}` }
  }
  return "0 hours"
}

export const TIME_RE = /<!--\s*atelier:time\s+(.+?)\s*-->/g

/** Every time marker in reading order, with the main line's running clock and any flashback offset. */
export function timeline(chapters) {
  let clock = 0, back = 0
  const out = []
  for (const c of chapters) {
    for (const m of c.text.matchAll(TIME_RE)) {
      const t = parseTime(m[1])
      if (t.kind === "forward") { clock += t.hours; back = 0 }
      if (t.kind === "back") back = t.hours
      if (t.kind === "return") back = 0
      out.push({ file: c.file, label: m[1], ...t, clock, back, offset: m.index })
    }
  }
  return out
}

/** Where in story time the end of the current chapter sits, as a line for the writer. */
export function timeNow(chapters, currentFile) {
  const upTo = []
  for (const c of chapters) { upTo.push(c); if (c.file === currentFile) break }
  const t = timeline(upTo).at(-1)
  if (!t) return ""
  const where = t.back ? `a flashback, ${humanTime(t.back)} before the main line` : `the main line, ${humanTime(t.clock)} after the book's first moment`
  return `TIME: the text being written is in ${where}${t.note ? ` (${t.note})` : ""}. Stay in that time until the author marks a jump.`
}

export const TIME_RULE = "- Lines like <!-- atelier:time +3 weeks --> are the author's time jumps: the text after one happens that long after the text before it; − means earlier (a flashback); \"return\" means back to the main line. Write in the time the latest marker sets. Never write a marker yourself."

/* ------------------------------------------------------------------ learning (phase 3) */

/** CIPHER-style: one edit → one short stated preference. Runs on the fast model. */
export function editPreference({ ai, final }) {
  const system = `An author kept a passage an AI drafted, then edited it. Compare the two and state what the edit says about the author's taste, as ONE short instruction to the AI (at most 14 words, e.g. "Cut sentences that explain a feeling already shown." or "Prefer concrete nouns to adjectives."). If the edit only fixes a typo, a fact or the plot, reply exactly NONE. Reply with the instruction only.`
  return { system, user: `AI DRAFT\n${ai}\n\nAUTHOR'S FINAL\n${final}`, maxTokens: 400, tier: "live" }
}

/** Rewrites the author profile from what their edits taught. The author's own wording wins. */
export function distillProfile({ prefs, profile }) {
  const system = `You maintain a short style profile of one author, learned from their edits to AI drafts. Rewrite it as at most 15 lines, each "Do …" or "Never …", most important first, each ending with how many observations support it in brackets, e.g. "Never explain a feeling the image already carries. [4]". Merge duplicates, drop one-offs that contradict a stronger pattern. Lines the author wrote or edited by hand in the current profile are theirs: keep them word for word. Reply with the lines only.`
  const user = `CURRENT PROFILE\n${profile?.trim() || "(empty)"}\n\nNEW OBSERVATIONS (newest last)\n${prefs.map((p) => `- ${p.text}`).join("\n")}`
  return { system, user, maxTokens: 4000 }
}

/** One chapter's memory: summary, open threads, promises made to the reader. */
export function chapterLedger({ file, text, earlier }) {
  const system = `You keep the memory of a novel in progress, one chapter at a time. Reply with JSON only:
{"summary": "<=120 words: what happens, in order, concretely>", "threads": ["<question this chapter leaves open>"], "promises": ["<something set up that the reader will expect to pay off>"], "time": "<when this chapter is set, if the text says>"}
At most 6 threads and 6 promises, each under 15 words.`
  return { system, user: `${earlier ? `EARLIER CHAPTERS\n${earlier}\n\n` : ""}CHAPTER ${file.replace(/\.md$/, "")}\n${text}`, maxTokens: 3000, tier: "live" }
}

/** New facts a passage establishes. Sampled several times; only facts most samples agree on are proposed. */
export function extractFacts({ segment, world, characters }) {
  const known = world.filter((w) => w.type === "fact" || w.type === "rule").map((w) => `- ${w.text}`).join("\n")
  const system = `List facts about the story world or its people that this new passage establishes for the first time: names, places, relationships, dates, objects, rules of the world. Only what the passage states or makes certain, never guesses or interpretation. Skip anything already in KNOWN. Reply with JSON only: {"facts":[{"about":"<character or thing>","fact":"<one sentence>"}]}. At most 6. An empty list is fine.`
  const user = `${known ? `KNOWN\n${known}\n\n` : ""}${characters.length ? `CHARACTERS: ${characters.map((c) => c.name).join(", ")}\n\n` : ""}NEW PASSAGE\n${segment}`
  return { system, user, maxTokens: 3000, tier: "live" }
}

const words = (s) => new Set(String(s).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
/** Word-set overlap, 0…1. Good enough to tell whether two short statements say the same thing. */
export function similarity(a, b) {
  const A = words(a), B = words(b)
  if (!A.size || !B.size) return 0
  let n = 0
  for (const w of A) if (B.has(w)) n++
  return n / Math.min(A.size, B.size)
}

/** Self-consistency: keep a fact only if at least `need` of the samples state it. */
export function agreedFacts(samples, need = 2, threshold = 0.6) {
  const out = []
  samples.forEach((list, si) => {
    for (const f of list) {
      const votes = samples.filter((other, oi) => oi === si || other.some((g) => similarity(f.fact, g.fact) >= threshold)).length
      if (votes >= need && !out.some((g) => similarity(f.fact, g.fact) >= threshold)) out.push(f)
    }
  })
  return out
}

/** At a chapter's end: clues gone quiet, plants with no echo, "toward" notes the book is drifting from. */
export function clueAudit({ ledger, world, pos }) {
  const notes = world.filter((w) => w.active !== false && (w.type === "clue" || w.type === "toward"))
  const system = `You audit a novel's clue and direction notes against its chapter memory. Reply with JSON only:
{"items":[{"id":"<note id>","kind":"quiet|no-echo|drifting|ready","note":"<one sentence the author can act on>"}]}
quiet: a clue not touched for several chapters. no-echo: planted but never surfaced again. drifting: recent chapters move away from a "toward" note. ready: a clue that has rested long enough to pay off. At most 6 items, most useful first. Never suggest prose.`
  const user = `POSITION: ${pos ? `${pos.pct.toFixed(0)}% of the planned length` : "length not set"}\n\nNOTES\n${notes.map((w) => `[${w.id}] (${w.type}${w.type === "clue" ? `, ${w.clue || "hold"}` : ""}) ${w.text}`).join("\n")}\n\nCHAPTER MEMORY\n${ledger}`
  return { system, user, maxTokens: 4000 }
}

/** What the writer is told about the author's taste: the profile, plus newer observations not yet distilled. */
export function tasteBlock(learn) {
  const profile = learn?.profile?.trim()
  const fresh = (learn?.prefs ?? []).filter((p) => !p.distilled).slice(-6).map((p) => `- ${p.text}`)
  if (!profile && !fresh.length) return ""
  return ["THE AUTHOR'S TASTE (learned from how they edit your drafts; follow it closely)", profile, fresh.length ? `Recent:\n${fresh.join("\n")}` : ""].filter(Boolean).join("\n")
}

/** Chapter summaries, for chapters that no longer fit in the manuscript window. */
export function ledgerText(chapters, ledger, files) {
  return chapters.filter((c) => files.includes(c.file) && ledger?.[c.file]?.summary)
    .map((c) => `## ${c.file.replace(/\.md$/, "")}\n${ledger[c.file].summary}${ledger[c.file].threads?.length ? `\nopen: ${ledger[c.file].threads.join("; ")}` : ""}`).join("\n\n")
}

/* ------------------------------------------------------------------ the story digest */

export const hashText = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) }

/** Everything the digest condenses, as one canonical text. Its hash says whether the digest is still current. */
export function digestSource({ chapters, world, characters, plot, ledger }) {
  return [
    worldBlock(world.filter((w) => w.type === "fact" || w.type === "toward")),
    castBlock(characters),
    acceptedPlot(plot).length ? "PLOT\n" + acceptedPlot(plot).map((p) => `- ${p.at}%${p.value ? ` (${p.value})` : ""}: ${p.text}`).join("\n") : "",
    ledgerText(chapters, ledger, chapters.map((c) => c.file)),
    timeline(chapters).map((t) => `${t.file}: ${t.label}`).join("\n"),
  ].filter(Boolean).join("\n\n")
}

/** Condenses the book's facts, direction, people, plot, chapter memory and time into one compact brief. */
export function makeDigest({ source, position: pos }) {
  const system = `You write the STORY DIGEST for a novel in progress: the one compact brief an AI co-writer reads before every sentence. Condense everything below into at most 900 words of plain Markdown, in this order:
## Now: where the story stands${pos ? ` (it is ${pos.pct.toFixed(0)}% through its planned length)` : ""}, in story time too
## Heading toward: the author's "toward" notes and the next plot points, in order
## People: one tight paragraph each for the characters who matter, including where each stands on their arc and where the arc goes next
## Facts that must hold: the ones a writer could get wrong
## Open threads and promises to the reader
Keep the author's decisions exact, never soften or reinterpret them. Leave out world rules and clues (they are given separately, word for word). No commentary.`
  return { system, user: source, maxTokens: 8000 }
}

/** Is a stored digest still true to its sources? */
export const digestFresh = (digest, args) => !!digest?.text && digest.hash === hashText(digestSource(args))

/* ------------------------------------------------------------------ branch cards (phase 4) */

export const AXES = ["reveal", "withhold", "character-turn", "structure", "world-rule", "reversal-of-reading"]

/**
 * Six candidate directions, each on a different axis and each grown out of the author's own notes.
 * The model states how likely each one is; the app keeps the less obvious ones (verbalized sampling).
 */
export function branchCards({ chapters, currentFile, world, characters, form, plot, ledger, learn, digest, history }) {
  const notes = world.filter((w) => w.active !== false && w.text.trim())
  const system = `You are a story editor offering an author directions their novel could branch in next. Never write prose. Reply with JSON only:
{"cards":[{"hook":"<=20 words: a question or a situation>","move":"<1-2 sentences: what changes in the story>","consequence":"<what this opens or closes later>","axis":"${AXES.join("|")}","touches":[{"ref":"<note id>","effect":"plant|echo|payoff|contradict|delay"}],"cost":"<what in the author's current plan this breaks or forces to change; 'none' is allowed>","reader_effect":"<what the reader will now suspect, or misread>","probability":<0-1: how likely a typical editor would suggest this>}]}
Exactly 6 cards, each on a DIFFERENT axis. Every card must grow out of this book's own notes and cite at least one note id in "touches". No generic genre twists. No new characters unless the axis is "structure". Respect the world rules: a card may contradict a fact only if its cost says so plainly.`
  const pos = form?.target ? position(chapters, currentFile, form) : null
  const user = [
    `NOTES (cite by id)\n${notes.map((w) => `[${w.id}] (${w.type}${w.type === "clue" ? `, ${w.clue || "hold"}` : ""}) ${w.text}`).join("\n")}`,
    digestFresh(digest, { chapters, world, characters, plot, ledger }) ? "STORY DIGEST\n" + digest.text : castBlock(characters),
    acceptedPlot(plot).length ? "AUTHOR'S PLAN\n" + acceptedPlot(plot).map((p) => `- ${p.at}%: ${p.text}`).join("\n") : "",
    tasteBlock(learn),
    history?.length ? `ALREADY OFFERED (don't repeat these or near-variants)\n${history.map((h) => `- ${h}`).join("\n")}` : "",
    `${pos ? `POSITION: ${pos.pct.toFixed(0)}% of the planned length\n` : ""}LATEST TEXT\n${storySoFar(chapters, currentFile, 12000)}`,
  ].filter(Boolean).join("\n\n")
  return { system, user, maxTokens: 16000 }
}

/** Keeps `n` cards: different axes, citing real notes, least obvious first. */
export function pickCards(cards, world, n = 3) {
  const ids = new Set(world.map((w) => w.id))
  const ok = (cards ?? []).filter((c) => c?.hook && AXES.includes(c.axis) && (c.touches ?? []).some((t) => ids.has(t.ref)))
  const out = []
  for (const c of [...ok].sort((a, b) => (a.probability ?? 0.5) - (b.probability ?? 0.5))) {
    if (out.length < n && !out.some((o) => o.axis === c.axis)) out.push(c)
  }
  return out
}

/** Two "no"s on the same axis or the same note make a draft rule the author can confirm. */
export function avoidDraft(rejections, world) {
  const recent = rejections.slice(-12)
  const by = (key) => { const m = new Map(); for (const r of recent) for (const k of key(r)) m.set(k, [...(m.get(k) ?? []), r]); return m }
  for (const [ref, rs] of by((r) => r.refs ?? [])) {
    if (rs.length >= 2) {
      const w = world.find((x) => x.id === ref)
      if (w) return { key: `ref:${ref}`, text: `Don't push “${w.text.slice(0, 70)}${w.text.length > 70 ? "…" : ""}” in a new direction for now.`, because: rs.map((r) => r.hook) }
    }
  }
  for (const [axis, rs] of by((r) => [r.axis])) {
    if (rs.length >= 2) return { key: `axis:${axis}`, text: `Hold back on ${axis.replace(/-/g, " ")} moves for now.`, because: rs.map((r) => r.hook) }
  }
  return null
}

/* ------------------------------------------------------------------ suggested edits (phase 5) */

export const EDIT_KINDS = ["continuity", "clarity", "line", "pacing", "tension", "voice"]

/**
 * At most five suggestions on the author's own text, continuity first. Small fixes come with a replacement;
 * craft notes come without one. The author's own paragraphs are the voice reference: never "improve" it.
 */
export function reviewEdits({ passage, chapters, currentFile, world, characters, form, plot, ledger, learn, digest, muted = [], rejected = [] }) {
  const kinds = EDIT_KINDS.filter((k) => !muted.includes(k))
  const system = `You are a careful editor reviewing a passage of the author's own novel. Reply with JSON only:
{"suggestions":[{"kind":"fix|note","category":"${kinds.join("|")}","quote":"<an EXACT, unbroken span copied from the passage, at most 30 words>","replacement":"<fix only: the corrected span; omit for notes>","reason":"<one line: why; tie it to the pacing or a note when relevant>"}]}
- At most 5, most important first. Continuity problems (contradicting the facts, rules, characters or story time) come first.
- fix: a small, local correction (a continuity slip, an unclear sentence, a real error). Change as few words as possible.
- note: a craft observation about pacing, tension or voice drift. Never rewrite for a note.
- PROTECT THE VOICE: the passage itself is the reference. Fragments, odd rhythm, repetition, dialect and unusual diction are choices. Never smooth them, never make it more explanatory, never rewrite a whole paragraph.
- Only these categories: ${kinds.join(", ")}.${rejected.length ? `\n- The author already declined these; don't raise them again: ${rejected.slice(-15).map((r) => `“${r}”`).join("; ")}` : ""}
- An empty list is a good answer when nothing needs changing.`
  const notes = digestFresh(digest, { chapters, world, characters, plot, ledger })
    ? worldBlock(world.filter((w) => w.type === "rule" || w.type === "clue")) + "\n\nSTORY DIGEST\n" + digest.text
    : [worldBlock(world), castBlock(characters)].filter(Boolean).join("\n\n")
  const user = [notes, tasteBlock(learn), pacingBlock({ chapters, currentFile, form, world, plot, passageWords: 0 }), timeNow(chapters, currentFile), "PASSAGE TO REVIEW\n" + passage].filter(Boolean).join("\n\n")
  return { system, user, maxTokens: 16000 }
}

/** "Show me a version" for a craft note: the smallest rewrite of the quoted span that acts on it. */
export function showVersion({ suggestion, passage }) {
  const system = `Rewrite ONLY the quoted span so it acts on the editor's note, in the author's own voice (match the passage's sentence length, diction and restraint). Change as little as possible. Reply with the rewritten span only.`
  return { system, user: `NOTE: ${suggestion.reason}\n\nSPAN\n${suggestion.quote}\n\nPASSAGE (for voice)\n${passage.slice(-4000)}`, maxTokens: 2000 }
}

/** Finds the suggestion's span in the chapter, forgiving curly/straight quotes and whitespace. */
export function locate(text, quote) {
  if (!quote) return -1
  const at = text.indexOf(quote)
  if (at >= 0) return at
  const norm = (s) => s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
  return norm(text).indexOf(norm(quote))
}

/* ------------------------------------------------------------------ answering an item */

const SHAPES = {
  fact: `{"text":"<the fact, one or two sentences>"}`,
  card: `{"hook":"…","move":"…","consequence":"…","cost":"…","reader_effect":"…"}`,
  suggestion: `{"kind":"fix|note","quote":"<unchanged>","replacement":"<fix only>","reason":"…"}`,
}

/** The author answered or corrected an item in their own words: rewrite it to be true to the answer. */
export function revise({ kind, item, answer, world, characters, digest, chapters, plot, ledger }) {
  const system = `The author of a novel answered or corrected an item Atelier proposed. Rewrite the item so it is exactly true to the author's answer: their words are canon and outrank everything else. Keep what the answer doesn't touch. Keep it as short as the original. Reply with JSON only, in this shape: ${SHAPES[kind]}
If the answer means the item should simply be dropped, reply {"drop": true}.`
  const ctx = digest && chapters && digestFresh(digest, { chapters, world, characters, plot, ledger }) ? "STORY DIGEST\n" + digest.text : [worldBlock(world), castBlock(characters)].filter(Boolean).join("\n\n")
  const user = [`${kind.toUpperCase()}\n${JSON.stringify(item)}`, `THE AUTHOR'S ANSWER\n${answer}`, ctx].filter(Boolean).join("\n\n")
  return { system, user, maxTokens: 4000 }
}

/* ------------------------------------------------------------------ advice mode and the inspiration paper */

/** Advice only: one short coaching note beside the page. It never writes the author's prose. */
export function advice({ chapters, currentFile, world, characters, form, plot, ledger, learn, digest, previous = [] }) {
  const system = `You sit beside an author while they write a novel, like a sharp editor reading over their shoulder. Give ONE piece of advice about what they just wrote or what the next beat could do.

- At most 28 words. Plain sentences. No greeting, no praise padding, no list.
- Never write the story for them: no sample sentences, no lines of dialogue, at most a 4-word phrase in quotes.
- Be specific to this text: name the character, the image, the move. Generic tips ("show, don't tell") are useless.
- Respect the world notes, character canon and pacing. If nothing needs saying, give a question that opens the next beat.
- Don't repeat earlier advice.`
  const { blocks, recent } = contextBlocks({ chapters, currentFile, world, characters, ledger, learn, plot, digest })
  const tail = [pacingBlock({ chapters, currentFile, form, world, plot, passageWords: 200 }), previous.length ? "EARLIER ADVICE (don't repeat)\n" + previous.map((a) => "- " + a).join("\n") : "", "THE PARAGRAPH BEING WRITTEN\n" + recent].filter(Boolean).join("\n\n")
  return { system, blocks: [...blocks, { text: tail, cache: false }], maxTokens: 300, tier: "live" }
}

/** Sorts a free-written brain dump into assumptions the author can answer yes or no. */
export function inspireSort({ text, decided = [], digest }) {
  const system = `An author has thought out loud about their story. Read their notes and pull out the assumptions hidden in them: what they seem to believe about the story, its people, its world, its ending and its meaning, including things they implied but never said.

Reply with JSON only:
{"assumptions":[{"text":"<one sentence the author can answer yes or no, phrased as a statement about the story: “Clara already knows the portrait is evidence.”>","area":"<premise|character|world|plot|theme|tone|ending>"}]}

- 6 to 12 new assumptions, the most decisive first. Each one sentence, at most 22 words.
- Statements, not questions. Concrete, about THIS story, in the author's own terms.
- Include a few the author may not have noticed they were making, and a few where their notes pull two ways.
- Never repeat or rephrase an assumption already decided below.`
  const user = [
    digest?.text ? "WHAT THE BOOK ALREADY ESTABLISHES\n" + digest.text : "",
    decided.length ? "ALREADY DECIDED\n" + decided.map((a) => `- ${a.answer === "yes" ? "TRUE" : "FALSE"}: ${a.text}`).join("\n") : "",
    "THE AUTHOR'S NOTES\n" + text,
  ].filter(Boolean).join("\n\n")
  return { system, user, maxTokens: 4000 }
}

/** The full picture: notes plus the author's yes/no answers, as one summary that helps them understand their story. */
export function inspireSummary({ text, decided = [], digest, name }) {
  const system = `Write the author a summary of their own story, built from their notes and the answers they gave. Its job is to show them what their story is, clearly enough that they understand it better than before.

Reply with JSON only:
{"summary":"<Markdown, 250-450 words, in sections: ## The story in a breath (2-3 sentences) ## Who it's about ## What it's really about ## Where it's going ## The tensions you're holding (where the notes pull two ways, or what's still undecided)>","themes":["<2-6 themes, 1-4 words each>"],"open":["<2-6 open questions the author still has to decide, each under 12 words>"]}

- An answer of FALSE means the opposite holds: never state a rejected assumption as true.
- Use the author's words and names. Don't invent plot they didn't suggest; where you infer, say "it seems".
- Address the author as "you". No praise, no hedging filler.`
  const user = [
    name ? `BOOK: ${name}` : "",
    digest?.text ? "WHAT THE BOOK ALREADY ESTABLISHES\n" + digest.text : "",
    decided.length ? "THE AUTHOR'S ANSWERS\n" + decided.map((a) => `- ${a.answer === "yes" ? "TRUE" : "FALSE"}: ${a.text}`).join("\n") : "",
    "THE AUTHOR'S NOTES\n" + text,
  ].filter(Boolean).join("\n\n")
  return { system, user, maxTokens: 6000 }
}

/* ------------------------------------------------------------------ transform */

export const POV = { keep: "Keep", first: "1st person", second: "2nd person", third: "3rd person" }
export const TENSE = { keep: "Keep", past: "Past", present: "Present" }
export const TFORM = { keep: "Keep", prose: "Prose", screenplay: "Screenplay", journal: "Journal", letters: "Letters" }

/** "first person, present" — the short name a transformed chapter or book carries. */
export function transformLabel({ pov, tense, form }) {
  return [form !== "keep" && TFORM[form].toLowerCase(), pov !== "keep" && POV[pov].replace(/^(\d)\w+/, (_, n) => ({ 1: "first", 2: "second", 3: "third" })[n]), tense !== "keep" && TENSE[tense].toLowerCase()].filter(Boolean).join(", ")
}

const FORM_RULE = {
  screenplay: `Write it as a screenplay in Fountain plain text. Scene headings on their own line, like INT. KITCHEN - NIGHT. Action in the present tense. A character's name in CAPITALS on its own line, their dialogue on the line right under it, a parenthetical in (brackets) on its own line between them when needed. Transitions such as CUT TO: on their own line. One blank line between elements. Every spoken line goes under its speaker's name; never leave dialogue in quotation marks inside action. A first-person narrator's inner voice becomes NAME (V.O.). Only what can be seen or heard: thoughts become action, a look, a silence, or V.O. where the source leans on an inner voice.`,
  journal: `Write it as journal entries by NARRATOR, in the first person, written after the events. Start each entry with a short day line as a Markdown heading (### Tuesday night). Keep the events in order; the entries may compress, but not invent.`,
  letters: `Write it as letters (or messages) between the characters, each with a salutation and a signature, carrying the same events in the same order.`,
  prose: `Write it as prose fiction: scene headings and action become narration; dialogue stays dialogue, in quotation marks.`,
}

/** Rewrite a passage, chapter or chapter of a book into another POV, tense or form. A conversion, not a new draft. */
export function transform({ text, pov = "keep", tense = "keep", form = "keep", narrator = "", fromScript = false, characters = [] }) {
  const who = narrator || "the viewpoint character"
  const asks = [
    pov !== "keep" && `Point of view: ${POV[pov]}${pov === "first" ? `, narrated by ${who}` : pov === "second" ? `, "you" being ${who}` : ""}.`,
    tense !== "keep" && `Tense: ${TENSE[tense].toLowerCase()}.`,
    form !== "keep" && FORM_RULE[form].replace("NARRATOR", who),
    form === "keep" && fromScript && "The text is a screenplay in Fountain plain text: keep it a screenplay in exactly that format.",
  ].filter(Boolean)
  const system = `You convert a piece of the author's fiction into another point of view, tense or form. It is a conversion, not a new draft.

- Keep every event, image, detail and line of dialogue, in the same order. Add nothing the text doesn't support. Cut only what the new form cannot hold.
- Keep the author's voice: sentence length, diction, restraint, what is left unsaid. Never more ornate or more explanatory than the source.
- Write in the language the text is written in.
- Lines like <!-- atelier:time … --> are the author's time markers: keep them exactly where they are.
- Change only what the conversion needs:
${asks.map((a) => "  - " + a).join("\n")}

Reply with the converted text only: no title, no notes, no code fences.`
  const cast = characters.length ? `CHARACTERS\n${characters.map((c) => `- ${c.name}${c.role ? ` — ${c.role}` : ""}`).join("\n")}\n\n` : ""
  const words = countWords(text)
  return { system, user: `${cast}TEXT TO CONVERT\n${text}`, maxTokens: Math.min(32000, Math.max(2000, Math.round(words * 3))), tier: "write" }
}

/** A model reply without the code fences it sometimes adds anyway. */
export const unfence = (s) => s.trim().replace(/^```[a-z]*\n([\s\S]*?)\n```$/, "$1")
