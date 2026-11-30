import { call, generate } from "./bridge.js"
import * as P from "./prompts.js"
import * as B from "./blocks.js"
import * as X from "./extras.js"
import * as SC from "./script.js"
import * as F from "./formats.js"

const $ = (id) => document.getElementById(id)
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
const uid = () => Math.random().toString(36).slice(2, 9)
/** Debounced call with `.flush()`, which runs a pending call now (used before switching books). */
const debounce = (fn, ms) => {
  let t = null, args = []
  const d = (...a) => { args = a; clearTimeout(t); t = setTimeout(() => { t = null; fn(...args) }, ms) }
  d.flush = () => { if (t) { clearTimeout(t); t = null; return fn(...args) } }
  return d
}

const DEFAULT_DIALS = [
  { id: "tension", kind: "scale", name: "tension", low: "relaxed", high: "strained", value: 0, on: false },
  { id: "pace", kind: "scale", name: "pace", low: "compressed", high: "expanded", value: 0, on: false },
  { id: "distance", kind: "scale", name: "distance", low: "outside view", high: "inside mind", value: 0, on: false },
  { id: "dread", kind: "scale", name: "dread", low: "calm", high: "dread", value: 0, on: false },
  { id: "mode", kind: "choice", name: "mode", options: ["dialogue", "action", "description", "memory"], choice: 2, on: false },
]

/* ------------------------------------------------------------------ state */

let book = null // { name, chapters: [{file, text}] }
let S = { version: 1, current: null, world: [], characters: [], dials: structuredClone(DEFAULT_DIALS), follow: true, form: null, card: 0 }
let takes = [] // continuation drafts for the current end of text
let takeIdx = -1
let taken = 0
let running = null
let lastCheck = { conflicts: [], moved: [] }
let hasKey = false
// the real app has no key yet; the browser preview always runs on the mock
const noKey = () => !hasKey && !!window.webkit
/** Fills a drawer with a short "add a key" panel instead of a spinner that never ends. */
function keyPanel(el, title, verb) {
  el.innerHTML = `<div class="br-head"><span>${title}</span><button class="x" data-act="close" aria-label="Close">×</button></div>
    <p class="rv-scope">Atelier needs a Claude key to ${verb}. It stays in your Keychain.</p>
    <button class="chip strong" data-act="key-settings">Open Settings</button>`
  el.focus()
}
document.addEventListener("click", (e) => { if (e.target.closest("[data-act=key-settings]")) { e.target.closest("aside").hidden = true; openSettings() } })
let prefs = X.mergePrefs() // global, across books: goals, AI mode, editor, timer (loaded from the Mac at start)
const aiMode = () => prefs.ai

const chapter = () => book?.chapters.find((c) => c.file === S.current)

let lastSaved = null
const savedLabel = () => (lastSaved ? `saved ${lastSaved.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}` : "saves as you type")
const saveState = debounce(() => book && call("saveState", { json: JSON.stringify(S, null, 2) }).then(() => { lastSaved = new Date(); document.querySelectorAll("[data-saved]").forEach((el) => (el.textContent = savedLabel())) }).catch(showError), 500)
const saveChapter = debounce(async () => {
  const c = chapter()
  if (!c) return
  try {
    await call("saveChapter", { file: c.file, text: c.text })
    $("save-state").textContent = "saved"
    trackWords(c)
  } catch (e) { showError(e) }
}, 700)

function showError(e) {
  const n = $("notice")
  n.hidden = false
  n.innerHTML = `<span>${esc(String(e.message ?? e))}</span><button aria-label="Dismiss">×</button>`
  n.querySelector("button").onclick = () => (n.hidden = true)
}

/* ------------------------------------------------------------------ book */

const FRESH = () => ({ version: 1, current: null, world: [], characters: [], dials: structuredClone(DEFAULT_DIALS), form: null, plot: [], card: 0, learn: {}, ledger: {}, cards: {}, stats: {}, edits: {} })

/** action: "lastBook" | "openBook" (folder picker) | "loadBook" ({path}) */
async function openBook(action, payload) {
  try {
    // the open book's unsaved edits land in its own folder before the bridge switches folders
    await Promise.all([saveChapter.flush(), saveState.flush()])
    const b = await call(action, payload)
    if (!b) return false
    book = { name: b.name, path: b.path, chapters: b.chapters }
    const saved = b.state ? JSON.parse(b.state) : {}
    S = { ...FRESH(), ...saved, dials: saved.dials ?? structuredClone(DEFAULT_DIALS) }
    // a new, empty book gets a real file to write into, so nothing typed can be unsaved
    if (!book.chapters.length) {
      book.chapters.push({ file: "Chapter One.md", text: "" })
      await call("saveChapter", { file: "Chapter One.md", text: "" })
    }
    S.characters.forEach((c) => { delete c.busy; delete c.filling })
    delete S.plotBusy
    S.learn ??= {}
    S.ledger ??= {}
    delete S.learn.auditBusy
    S.cards ??= {}
    delete S.cards.busy
    S.edits ??= {}
    delete S.edits.busy
    delete S.learn.digestBusy
    if (S.follow === undefined) S.follow = S.live ?? true // older books stored this as S.live
    delete S.live
    mode = "follow" // a read cut off by quitting must not stay "reading" forever
    if (!book.chapters.some((c) => c.file === S.current)) S.current = book.chapters.at(-1)?.file ?? null
    $("title").textContent = $("title").dataset.text = book.name
    $("empty").hidden = true
    $("page").hidden = false
    resetTakes()
    renderAll()
    const wrap = $("page-wrap")
    wrap.scrollTop = wrap.scrollHeight
    return true
  } catch (e) { showError(e); return false }
}

/* ------------------------------------------------------------------ shelf */

async function showShelf() {
  $("shelf").hidden = false
  const books = (await call("shelf").catch(showError)) ?? []
  const when = (ms) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
  $("shelf-grid").innerHTML = books.map((b, i) => `
    <article class="spine ${b.current ? "current" : ""} ${b.missing ? "missing" : ""}" data-path="${esc(b.path)}" style="--i:${i}">
      <span class="spine-idx">${String(i + 1).padStart(2, "0")}</span>
      <h3>${esc(b.name)}</h3>
      <p class="spine-meta">${b.missing ? `Folder not found<br><span class="spine-fix"><button class="chip" data-act="locate">Locate…</button><button class="chip" data-act="remove">Remove</button></span>` : `${b.chapters} chapter${b.chapters === 1 ? "" : "s"} · ${b.words.toLocaleString("en-GB")} words<br>edited ${when(b.modified)}`}</p>
      ${b.current ? `<span class="spine-tag">open</span>` : ""}
      ${b.missing ? "" : `<button class="x" data-act="remove" aria-label="Remove ${esc(b.name)} from the shelf">×</button>`}
    </article>`).join("")
    + `<button class="spine add" id="shelf-add" style="--i:${books.length}"><span>＋</span>Add a book<small>a folder of .md chapters, or a new empty folder</small></button>`
    + `<button class="spine add" id="shelf-import" style="--i:${books.length + 1}"><span>↧</span>Import a file<small>PDF, Word, Final Draft or text. Becomes a new book in Documents/Atelier; the file stays as it is.</small></button>`
}

$("shelf-grid").addEventListener("click", async (e) => {
  if (e.target.closest("#shelf-import")) return importFile()
  if (e.target.closest("#shelf-add")) { if (await openBook("openBook")) $("shelf").hidden = true; return }
  const spine = e.target.closest(".spine")
  if (!spine) return
  if (e.target.dataset.act === "remove") { await call("removeFromShelf", { path: spine.dataset.path }); return showShelf() }
  if (e.target.dataset.act === "locate") { if (await locateBook(spine.dataset.path)) $("shelf").hidden = true; else showShelf(); return }
  if (spine.classList.contains("missing")) return
  if (await openBook("loadBook", { path: spine.dataset.path })) $("shelf").hidden = true
})
/** A moved folder: open it where it is now, then drop the stale entry. */
async function locateBook(oldPath) {
  if (!(await openBook("openBook"))) return false
  if (book.path !== oldPath) await call("removeFromShelf", { path: oldPath })
  return true
}
$("close-shelf").onclick = () => ($("shelf").hidden = true)
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("shelf").hidden && book) $("shelf").hidden = true })

function renderAll() {
  renderChapters()
  renderText()
  renderDials()
  renderWorld()
  renderDeck()
  renderAiButton()
  renderCounter()
  renderAdvice()
  renderForm()
  renderMemoryBadge()
  renderBranchBadge()
  renderReviewBadge()
  learnSoon() // catch up: chapter memory, facts and digest for a book that was just opened
}

function renderChapters() {
  $("chapters").innerHTML = (book?.chapters ?? []).map((c, i) =>
    `<button data-file="${esc(c.file)}" class="${c.file === S.current ? "on" : ""}" title="${esc(c.file)}">${String(i + 1).padStart(2, "0")} ${esc(c.file.replace(/\.md$/, ""))}</button>`).join("")
    + (book ? `<button data-act="new-chapter" title="New chapter" aria-label="New chapter">＋</button>` : "")
}

async function newChapter() {
  await saveChapter.flush()
  // a chapter ends: remember it, then check the clues against the whole book so far
  learn({ force: true }).then(() => S.world.some((w) => w.type === "clue" || w.type === "toward") && runAudit())
  if (!(S.cards.deck ?? []).length) { S.cards.offer = true; renderBranchBadge() }
  let n = book.chapters.length + 1
  while (book.chapters.some((c) => c.file === `Chapter ${n}.md`)) n++
  const file = `Chapter ${n}.md`
  try {
    await call("saveChapter", { file, text: "" }) // the file exists before a word is typed into it
    book.chapters.push({ file, text: "" })
    S.current = file
    resetTakes(); renderChapters(); renderText(); saveState()
    document.querySelector(".tail .block")?.focus()
  } catch (e) { showError(e) }
}

$("chapters").onclick = (e) => {
  if (e.target.closest("[data-act=new-chapter]")) return newChapter()
  const file = e.target.closest("button")?.dataset.file
  if (!file || file === S.current) return
  S.current = file
  resetTakes()
  renderChapters()
  renderText()
  $("page-wrap").scrollTop = $("page-wrap").scrollHeight
  saveState()
}

/* ------------------------------------------------------------------ story */

const pageEl = $("page")
let doc = { blocks: [], seps: [] }

function blockHTML(b, i, tag) {
  if (b.kind === "break") return `<div class="block break" data-i="${i}" aria-label="Scene break">◇</div>`
  if (b.kind === "time") return `<div class="block time" data-i="${i}" contenteditable="false" role="button" tabindex="0" title="A jump in story time. Click to change it.">${esc(timeChip(b.display))}</div>`
  return `<${tag} class="block ${esc(b.kind)}" data-i="${i}" contenteditable="plaintext-only" spellcheck="${prefs.spellcheck}">${esc(b.display)}</${tag}>`
}

/** Every block but the last is its own paragraph; the last runs inline into the ghost text. */
function renderText() {
  renderScriptChip()
  if (SC.isScript(chapter()?.text)) return renderScript()
  pageEl.classList.remove("script")
  $("flight").classList.remove("script")
  doc = B.split(chapter()?.text ?? "")
  const last = doc.blocks.length - 1
  // the file's final newline stays in the file but not under the cursor, or writing would start on an empty line
  const tb = doc.blocks[last]
  if (tb.kind === "para") { tb.trail = tb.display.match(/\n+$/)?.[0] ?? ""; tb.display = tb.display.slice(0, tb.display.length - tb.trail.length) }
  pageEl.innerHTML = doc.blocks.slice(0, last).map((b, i) => blockHTML(b, i, "div")).join("")
    + `<div class="tail">${blockHTML(doc.blocks[last], last, "span")}<span id="ghost" class="ghost" aria-live="polite"></span></div>`
  renderGhost()
  if (!$("review").hidden) paintHighlights()
}

/** The text of an editable block: text nodes as they are, a <br> as a newline, except the trailing <br> WebKit adds as a placeholder (innerText reports it as a stray newline). */
function blockText(el) {
  let out = ""
  const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 3) out += c.data; else if (c.nodeName === "BR") { if (c !== el.lastChild) out += "\n" } else walk(c) } }
  walk(el)
  return out
}

/*
 * Two kinds of grey text after the cursor:
 *  - Follow me: the next sentence or two from the fast model, refreshed as you write. If you type
 *    what it predicted, the rest stays; if you write something else, it is dropped and re-forms.
 *  - A take ("Write a passage", ⌘⇧↵): a longer passage on the writing model, with alternates and a slider.
 */
let mode = "follow" // "follow" | "take"
// recent suggestions, newest first, each with the text it was asked for: the one the author is still
// writing along with shows, so a wrong word typed and deleted brings its suggestion back
let follows = [] // [{ base, raw, handle }]
const FOLLOW_KEEP = 5
let followTimer = null

/** The chapter as it is being written: without the file's trailing newlines. */
const endText = (c) => (c?.text ?? "").replace(/\n+$/, "")
const followGhost = () => (mode === "follow" && aiMode() === "live" ? X.visibleGhost(follows, endText(chapter())).rest : "")
const ghostText = () => (mode === "take" ? X.joinGhost(endText(chapter()), takes[takeIdx] ?? "") : followGhost())

pageEl.addEventListener("input", (e) => {
  const c = chapter()
  const el = e.target.closest(".block")
  if (!el) return
  if (!c) return showError(new Error("This text has no chapter file to go into and is NOT saved. Click ＋ next to the chapter tabs first."))
  const b = doc.blocks[Number(el.dataset.i)]
  b.display = blockText(el)
  b.raw = B.rebuild(b, b.display) + (b.trail ?? "")
  c.text = B.join(doc)
  $("save-state").textContent = "…"
  saveChapter()
  if (mode === "take" && takes.length) { resetTakes(); mode = "follow" }
  renderGhost() // the ghost follows the text: kept while it matches, hidden (not lost) when it doesn't
  scheduleFollow(e.inputType ?? "")
  scheduleAdvice(e.inputType ?? "")
  renderCounter()
})

function dropFollow() {
  follows.forEach((f) => f.handle?.cancel())
  follows = []
  renderGhost()
}

/** The caret is at the end of the chapter (where the writing happens), with nothing selected. */
function caretAtEnd() {
  const sel = getSelection()
  const tail = pageEl.querySelector(".tail .block")
  if (!sel?.isCollapsed || !tail || !tail.contains(sel.focusNode)) return false
  const r = document.createRange()
  r.selectNodeContents(tail)
  r.setStart(sel.focusNode, sel.focusOffset)
  return r.toString().trim() === ""
}

function scheduleFollow(inputType = "") {
  clearTimeout(followTimer)
  if (SC.isScript(chapter()?.text)) return // shortcut: Follow me writes prose; script chapters get Transform instead
  if (aiMode() !== "live" || mode !== "follow" || inputType.startsWith("delete") || !caretAtEnd()) return
  if (followGhost().trim()) return // the ghost still matches what they're writing
  const text = endText(chapter())
  const sentenceEnd = /[.!?…]["”’)]?\s*$/.test(text)
  followTimer = setTimeout(() => requestFollow(!sentenceEnd), sentenceEnd ? 120 : prefs.followDelay)
}

async function requestFollow(complete) {
  const c = chapter()
  if (!c || aiMode() !== "live" || (!hasKey && window.webkit)) return
  follows.forEach((f) => f.handle?.cancel()) // a newer question supersedes; finished answers stay to come back to
  follows = follows.filter((f) => f.raw.trim())
  const req = P.follow({ chapters: book.chapters, currentFile: S.current, world: S.world, dials: S.dials, characters: S.characters, form: S.form, plot: S.plot, ledger: S.ledger, learn: S.learn, digest: S.digest, complete })
  const f = { base: endText(c), raw: "", handle: null }
  f.handle = generate(req, (_, full) => { f.raw = full; renderGhost() })
  follows = [f, ...follows].slice(0, FOLLOW_KEEP)
  try { await f.handle } catch (e) { if (follows[0] === f) showError(e); follows = follows.filter((x) => x !== f || x.raw.trim()) }
  f.handle = null
  renderGhost()
}

function resetTakes() {
  running?.cancel()
  running = null
  takes = []
  takeIdx = -1
  taken = 0
  lastCheck = { conflicts: [], moved: [] }
  dropFollow()
  renderWorld()
}

function currentTokens() { return P.tokens(ghostText()) }

function renderGhost() {
  const toks = currentTokens()
  taken = mode === "take" ? Math.min(taken, toks.length) : 0
  const kept = toks.slice(0, taken).join("")
  const rest = toks.slice(taken).map((t, i) => `<span data-i="${taken + i + 1}">${esc(t)}</span>`).join("")
  const busy = mode === "take" ? !!running : aiMode() === "live" && !!follows[0]?.handle
  const ghostEl = $("ghost")
  if (ghostEl) {
    ghostEl.className = `ghost ${mode}`
    ghostEl.innerHTML = `<span class="kept">${esc(kept)}</span><span class="rest">${rest}</span>${busy ? '<span class="cursor"></span>' : ""}`
  }
  const scrub = $("scrub")
  scrub.max = toks.length
  scrub.value = taken
  scrub.disabled = mode !== "take"
  $("taken").textContent = mode === "take" ? `${taken} / ${toks.length} words` : toks.length ? "Tab · ⌥→ · Esc" : ""
  const hasTake = mode === "take" && takes.length > 0
  $("alt-label").textContent = hasTake ? `take ${takeIdx + 1} / ${takes.length}` : ""
  $("flight").classList.toggle("no-take", !hasTake) // take controls only once a take exists
  $("take").disabled = !toks.length
  $("take").classList.toggle("off", !toks.length)
  document.body.classList.toggle("generating", busy)
}

pageEl.addEventListener("click", (e) => {
  const i = e.target.closest(".ghost") && e.target.dataset?.i
  if (!i) return
  if (mode === "take") { taken = Number(i); renderGhost() } else keepWords(Number(i))
})
$("scrub").oninput = (e) => { taken = Number(e.target.value); renderGhost() }
$("alt-prev").onclick = () => { if (takeIdx > 0) { takeIdx--; taken = 0; renderGhost() } }
$("alt-next").onclick = () => { if (takeIdx < takes.length - 1) { takeIdx++; taken = 0; renderGhost() } }
$("regen").onclick = () => newTake()
$("take").onclick = () => keepWords(mode === "take" && taken ? taken : Infinity)
$("live").onclick = () => noKey() && aiMode() !== "off" ? openSettings() : setAiMode({ live: "advice", advice: "off", off: "live" }[aiMode()])

/** Write a passage: a longer passage on the writing model. */
async function newTake() {
  const c = chapter()
  if (!c) return
  if (SC.isScript(c.text)) return toast("Write a passage works on prose chapters. For a script, use Convert → Transform.")
  if (!hasKey && window.webkit) return showError(new Error("No Claude key yet. Open Settings (⌘,) and add your Claude key."))
  running?.cancel()
  dropFollow()
  if (mode !== "take") { takes = []; mode = "take" }
  takes.push("")
  if (takes.length > 6) takes.shift()
  takeIdx = takes.length - 1
  taken = 0
  const idx = takeIdx
  const req = P.continuation({ chapters: book.chapters, currentFile: S.current, world: S.world, dials: S.dials, characters: S.characters, form: S.form, plot: S.plot, ledger: S.ledger, learn: S.learn, digest: S.digest })
  const handle = generate(req, (_, full) => { takes[idx] = full; renderGhost() })
  running = handle
  renderGhost()
  try {
    const text = await handle
    takes[idx] = text
    if (running === handle) { running = null; renderGhost(); checkTake(text) }
  } catch (e) {
    if (running === handle) { running = null; renderGhost() }
    showError(e)
  }
}

async function checkTake(passage) {
  if (!S.world.some((w) => w.active !== false && w.type !== "toward")) return
  try {
    const out = P.parseJSON(await generate(P.check({ world: S.world, passage })))
    if (out) { lastCheck = { conflicts: out.conflicts ?? [], moved: out.moved ?? [] }; renderWorld() }
  } catch { /* a failed check never blocks writing */ }
}

/** Keeps the first n words of the grey text (Infinity: all of it) and puts the cursor after them. */
function keepWords(n) {
  const c = chapter()
  const toks = currentTokens()
  if (!c || !toks.length) return
  const kept = toks.slice(0, n).join("")
  c.text = endText(c) + kept + (c.text.match(/\n+$/)?.[0] ?? "") // before the file's final newline
  $("save-state").textContent = "…"
  saveChapter()
  if (mode === "take") {
    const rest = toks.slice(n).join("")
    takes = rest.trim() ? [rest] : [] // the rest of this take still follows on; other takes no longer do
    takeIdx = takes.length - 1
    taken = 0
    if (!takes.length) mode = "follow"
  }
  renderText()
  focusEnd()
  rereadMentioned(kept)
  noteKept(kept)
  maybeOfferBranches()
  scheduleFollow() // the ghost ran out: ask for the next sentence straight away
}

const sentenceWords = (toks) => { const i = toks.findIndex((t) => /[.!?…]["”’)]?$/.test(t)); return i < 0 ? toks.length : i + 1 }

function focusEnd() {
  const tail = pageEl.querySelector(".tail .block")
  if (!tail) return
  tail.focus()
  const r = document.createRange()
  r.selectNodeContents(tail)
  r.collapse(false)
  getSelection().removeAllRanges()
  getSelection().addRange(r)
  $("page-wrap").scrollTop = $("page-wrap").scrollHeight
}

document.addEventListener("keydown", (e) => {
  const inField = e.target.closest?.("textarea, input, .card, select")
  const hasGhost = currentTokens().length > 0
  if (e.metaKey && e.shiftKey && e.key === "Enter") { e.preventDefault(); newTake() }
  else if (e.metaKey && e.key === "Enter" && !inField) { e.preventDefault(); keepWords(mode === "take" && taken ? taken : Infinity) }
  else if (e.metaKey && e.key.toLowerCase() === "r") { e.preventDefault(); newTake() }
  else if (inField || !$("sheet").hidden || !$("shelf").hidden || !$("arc").hidden || !$("dial").hidden || !$("branches").hidden || !$("memory").hidden || !$("review").hidden || document.querySelector(".x-overlay:not([hidden])")) return
  else if (e.key === "Tab" && hasGhost && !e.shiftKey) { e.preventDefault(); keepWords(sentenceWords(currentTokens())) }
  else if (e.altKey && e.key === "ArrowRight" && hasGhost) { e.preventDefault(); keepWords(1) }
  else if (e.key === "Escape" && hasGhost && $("shelf").hidden) { e.preventDefault(); if (mode === "take") { resetTakes(); mode = "follow" } else dropFollow() }
})

/* ------------------------------------------------------------------ dials */

function renderDials() {
  $("dials").innerHTML = S.dials.map((d) => {
    const head = `<button class="dial-name" data-act="toggle" aria-pressed="${d.on}">${esc(d.name)}</button>`
    const body = d.kind === "choice"
      ? `<div class="seg">${d.options.map((o, i) => `<button data-act="choice" data-i="${i}" class="${i === (d.choice ?? 0) ? "on" : ""}">${esc(o)}</button>`).join("")}</div>`
      : `<div class="scale"><span>${esc(d.low)}</span><input type="range" min="-100" max="100" value="${Math.round((d.value ?? 0) * 100)}" data-act="value" aria-label="${esc(d.name)}"><span>${esc(d.high)}</span></div>`
    const read = d.on ? `<span class="dial-read">${esc(P.dialLine(d).replace(/^[^:]+:\s*/, ""))}</span>` : `<span class="dial-read off">off</span>`
    return `<div class="dial ${d.on ? "on" : ""}" data-id="${esc(d.id)}">${head}${body}${read}<button class="x" data-act="remove" aria-label="Remove ${esc(d.name)}">×</button></div>`
  }).join("") + `<form class="dial add-dial" id="add-dial"><input placeholder="＋ dial  e.g.  Clara: calm | frantic" aria-label="New dial" /></form>`
  $("add-dial").onsubmit = (e) => {
    e.preventDefault()
    const v = e.target.querySelector("input").value.trim()
    const m = v.match(/^([^:]+):\s*(.+)$/)
    if (!m) return
    const opts = m[2].split(/\s*[|/]\s*/).filter(Boolean)
    if (opts.length < 2) return
    S.dials.push(opts.length === 2
      ? { id: uid(), kind: "scale", name: m[1].trim(), low: opts[0], high: opts[1], value: 0, on: true }
      : { id: uid(), kind: "choice", name: m[1].trim(), options: opts, choice: 0, on: true })
    renderDials(); saveState(); dialChanged()
  }
}

const dialChanged = debounce(() => { if (mode === "take" && takes.length) newTake(); else if (follows.length) { dropFollow(); scheduleFollow() } }, 700)

$("dials").addEventListener("click", (e) => {
  const act = e.target.dataset.act
  const d = S.dials.find((x) => x.id === e.target.closest(".dial")?.dataset.id)
  if (!d || !act || act === "value") return
  if (act === "toggle") d.on = !d.on
  if (act === "choice") { d.choice = Number(e.target.dataset.i); d.on = true }
  if (act === "remove") S.dials = S.dials.filter((x) => x !== d)
  renderDials(); saveState(); dialChanged()
})
$("dials").addEventListener("input", (e) => {
  if (e.target.dataset.act !== "value") return
  const el = e.target.closest(".dial")
  const d = S.dials.find((x) => x.id === el.dataset.id)
  d.value = Number(e.target.value) / 100
  d.on = true
  el.classList.add("on")
  el.querySelector(".dial-name").setAttribute("aria-pressed", "true")
  el.querySelector(".dial-read").className = "dial-read"
  el.querySelector(".dial-read").textContent = P.dialLine(d).replace(/^[^:]+:\s*/, "")
  saveState(); dialChanged()
})

/* ------------------------------------------------------------------ world */

let worldType = "auto"
$("world-form").querySelectorAll("[data-type]").forEach((b) => (b.onclick = () => {
  worldType = b.dataset.type
  $("world-form").querySelectorAll("[data-type]").forEach((x) => x.classList.toggle("on", x === b))
}))
$("world-form").onsubmit = (e) => { e.preventDefault(); addWorld() }
$("world-text").onkeydown = (e) => { if (e.metaKey && e.key === "Enter") { e.preventDefault(); addWorld() } }

async function addWorld() {
  const text = $("world-text").value.trim()
  if (!text || !book) return
  const entry = { id: uid(), type: worldType === "auto" ? P.guessType(text) : worldType, text, active: true, clue: "plant" }
  S.world.unshift(entry)
  $("world-text").value = ""
  renderWorld(entry.id)
  saveState()
  if (worldType === "auto" && (hasKey || !window.webkit)) {
    try {
      const word = (await generate(P.classify(text))).trim().toLowerCase().match(/rule|fact|toward|clue/)?.[0]
      if (word && word !== entry.type) { entry.type = word; renderWorld(entry.id); saveState() }
    } catch { /* keep the guess */ }
  }
  if (takes.length) dialChanged()
}

const TYPE_NAMES = { rule: "Rules", fact: "Facts", toward: "Toward", clue: "Clues" }
const CLUE_STEPS = ["hold", "plant", "echo", "payoff"]

function renderWorld(fresh) {
  const list = $("world-list")
  if (!book) { list.innerHTML = ""; return }
  const conflicts = new Map(lastCheck.conflicts.map((c) => [c.id, c.why]))
  const moved = new Set(lastCheck.moved)
  list.innerHTML = ["rule", "fact", "toward", "clue"].map((type) => {
    const items = S.world.filter((w) => w.type === type)
    if (!items.length) return ""
    return `<h3>${TYPE_NAMES[type]} <span>${items.length}</span></h3>` + items.map((w) => `
      <article class="note ${w.active === false ? "muted" : ""} ${conflicts.has(w.id) ? "conflict" : ""} ${moved.has(w.id) ? "moved" : ""} ${w.id === fresh ? "fresh" : ""}" data-id="${esc(w.id)}">
        <button class="pin" data-act="active" aria-pressed="${w.active !== false}" title="${w.active === false ? "Ignored by Atelier" : "Atelier obeys this"}"></button>
        <p contenteditable="plaintext-only" data-act="edit">${esc(w.text)}</p>
        <div class="note-meta">
          <select data-act="type" aria-label="Kind">${Object.keys(TYPE_NAMES).map((t) => `<option value="${t}" ${t === w.type ? "selected" : ""}>${t}</option>`).join("")}</select>
          ${type === "clue" ? `<button data-act="clue" class="clue-step">${esc(w.clue || "hold")}</button>` : ""}
          ${conflicts.has(w.id) ? `<em>breaks: ${esc(conflicts.get(w.id))}</em>` : ""}
          ${moved.has(w.id) ? `<em class="ok">moved in this take</em>` : ""}
          <button class="x" data-act="remove" aria-label="Delete note">×</button>
        </div>
      </article>`).join("")
  }).join("") || `<p class="hint">Nothing yet. Rules hold forever, facts are what happened, “toward” is where you want to end up, clues get planted, echoed and paid off.</p>`
}

$("world-list").addEventListener("click", (e) => {
  const act = e.target.dataset.act
  const w = S.world.find((x) => x.id === e.target.closest(".note")?.dataset.id)
  if (!w || !act) return
  if (act === "active") w.active = w.active === false
  if (act === "clue") {
    w.clue = CLUE_STEPS[(CLUE_STEPS.indexOf(w.clue || "hold") + 1) % CLUE_STEPS.length]
    if (w.clue === "plant") w.plantedAt = P.position(book.chapters, S.current, S.form).written // pacing lets it rest before payoff
  }
  if (act === "remove") S.world = S.world.filter((x) => x !== w)
  if (act === "edit") return
  renderWorld(); saveState()
})
$("world-list").addEventListener("change", (e) => {
  const w = S.world.find((x) => x.id === e.target.closest(".note")?.dataset.id)
  if (w && e.target.dataset.act === "type") { w.type = e.target.value; renderWorld(); saveState() }
})
$("world-list").addEventListener("input", (e) => {
  const w = S.world.find((x) => x.id === e.target.closest(".note")?.dataset.id)
  if (w && e.target.dataset.act === "edit") { w.text = e.target.innerText; saveState() }
})

/* ------------------------------------------------------------------ cast */

const deck = $("deck")

function renderDeck() {
  const cs = S.characters
  S.card = Math.max(0, Math.min(S.card ?? 0, cs.length - 1))
  $("cast-count").textContent = cs.length ? `${cs.length} characters` : ""
  $("card-pos").textContent = cs.length ? `${S.card + 1} / ${cs.length}` : ""
  if (!cs.length) {
    deck.innerHTML = `<p class="hint">${book ? "“Find characters” reads the book and deals you a card for each person in it. Each card holds what Atelier thinks of them, and on the back, what you decide." : ""}</p>`
    return
  }
  // cards are built once per character and then only re-positioned, so transitions run
  const existing = new Map([...deck.querySelectorAll(".card")].map((el) => [el.dataset.id, el]))
  deck.querySelector(".hint")?.remove()
  cs.forEach((c, i) => {
    let el = existing.get(c.id)
    if (!el) { el = document.createElement("article"); el.className = "card"; el.dataset.id = c.id; deck.appendChild(el) }
    existing.delete(c.id)
    if (el.dataset.v !== cardVersion(c)) { el.innerHTML = cardHTML(c); el.dataset.v = cardVersion(c) }
    const d = i - S.card
    el.style.setProperty("--d", d)
    el.style.setProperty("--ad", Math.abs(d))
    el.classList.toggle("active", d === 0)
    el.classList.toggle("past", d < 0)
    el.classList.toggle("gone", d > 3)
    el.setAttribute("aria-hidden", String(d !== 0))
  })
  existing.forEach((el) => el.remove())
}

const cardVersion = (c) => [c.name, c.role, c.read, c.wants, c.hides, c.voice, c.updatedAt, c.busy, c.flipped, JSON.stringify(c.sheet ?? {})].join("|")

function cardHTML(c) {
  const when = c.updatedAt ? new Date(c.updatedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "not read yet"
  const field = (label, v) => (v ? `<dt>${label}</dt><dd>${esc(v)}</dd>` : "")
  return `<div class="card-inner ${c.flipped ? "flipped" : ""}">
    <div class="face front">
      <div class="card-top"><span>Atelier reads</span><span>${esc(when)}</span></div>
      <div class="face-body">
        <h2 class="glitch" data-text="${esc(c.name)}" data-act="sheet" title="Open the character sheet">${esc(c.name)}</h2>
        <p class="role">${esc(c.role || "—")}</p>
        ${sheetSummary(c)}
        ${c.busy ? `<p class="reading">reading the manuscript<span class="cursor"></span></p>` : c.read ? `<p class="read">${esc(c.read)}</p>` : `<p class="read dim">No reading yet.</p>`}
        <dl>${field("Wants", c.wants)}${field("Hides", c.hides)}${field("Voice", c.voice)}</dl>
      </div>
      <div class="card-actions"><button class="chip" data-act="reread">Re-read</button><button class="chip strong" data-act="sheet">Sheet</button><button class="chip" data-act="flip">Notes ↻</button></div>
    </div>
    <div class="face back">
      <div class="card-top"><span>You decide</span><span>canon</span></div>
      <input class="name-edit" data-act="name" value="${esc(c.name)}" aria-label="Name" />
      <textarea data-act="notes" placeholder="What is true about ${esc(c.name)}, whatever the text says so far. Atelier will never contradict this.">${esc(c.notes || "")}</textarea>
      <div class="card-actions"><button class="chip" data-act="flip">↻ Atelier's read</button><button class="chip danger" data-act="delete">Remove</button></div>
    </div>
  </div>`
}

function goCard(n) {
  if (!S.characters.length) return
  S.card = (n + S.characters.length) % S.characters.length
  renderDeck(); saveState()
}
$("card-prev").onclick = () => goCard(S.card - 1)
$("card-next").onclick = () => goCard(S.card + 1)
deck.addEventListener("keydown", (e) => {
  if (e.target !== deck) return
  if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); goCard(S.card + 1) }
  if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); goCard(S.card - 1) }
})
let wheelLock = 0
deck.addEventListener("wheel", (e) => {
  // over a card's text the wheel scrolls the text; anywhere else it flips through the deck
  const body = e.target.closest(".face-body, textarea")
  if (body && body.scrollHeight > body.clientHeight + 1) return
  e.preventDefault()
  if (Date.now() < wheelLock || Math.abs(e.deltaY) < 8) return
  wheelLock = Date.now() + 420
  goCard(S.card + Math.sign(e.deltaY))
}, { passive: false })

deck.addEventListener("click", (e) => {
  const card = e.target.closest(".card")
  if (!card) return
  const i = S.characters.findIndex((c) => c.id === card.dataset.id)
  if (i !== S.card) return goCard(i) // clicking a card behind brings it forward
  const c = S.characters[i]
  const act = e.target.dataset.act
  if (act === "flip") { c.flipped = !c.flipped; renderDeck(); saveState() }
  if (act === "reread") reread(c)
  if (act === "sheet") openSheet(c.id)
  if (act === "delete") { const [gone] = S.characters.splice(i, 1); renderDeck(); saveState()
    toast(`Removed ${gone.name || "the card"}.`, ["Undo", () => { S.characters.splice(i, 0, gone); S.card = i; renderDeck(); saveState() }]) }
})
deck.addEventListener("input", (e) => {
  const c = S.characters.find((x) => x.id === e.target.closest(".card")?.dataset.id)
  if (!c) return
  if (e.target.dataset.act === "notes") c.notes = e.target.value
  if (e.target.dataset.act === "name") c.name = e.target.value
  saveState()
})
deck.addEventListener("change", (e) => { if (e.target.dataset.act === "name") renderDeck() })

$("add-char").onclick = () => {
  if (!book) return
  S.characters.push({ id: uid(), name: "New character", role: "", notes: "", flipped: true })
  S.card = S.characters.length - 1
  renderDeck(); saveState()
  deck.querySelector(".card.active .name-edit")?.select()
}

$("find-cast").onclick = async () => {
  if (!book) return
  const btn = $("find-cast")
  btn.disabled = true
  btn.textContent = "Reading…"
  try {
    const out = P.parseJSON(await generate(P.findCast({ chapters: book.chapters, currentFile: S.current, characters: S.characters })))
    for (const f of out?.characters ?? []) {
      if (!f.name) continue
      const key = f.name.toLowerCase()
      const same = S.characters.find((c) => c.name.toLowerCase() === key || key.split(" ")[0] === c.name.toLowerCase().split(" ")[0])
      if (same) { if (!same.role) same.role = f.role } else S.characters.push({ id: uid(), name: f.name, role: f.role ?? "", notes: "" })
    }
    renderDeck(); saveState()
  } catch (e) { showError(e) } finally { btn.disabled = false; btn.textContent = "Find characters" }
}

async function reread(c) {
  if (c.busy) return
  c.busy = true
  renderDeck()
  try {
    const out = P.parseJSON(await generate(P.readCharacter({ chapters: book.chapters, currentFile: S.current, character: c, world: S.world })))
    if (out) Object.assign(c, { role: out.role || c.role, read: out.read, wants: out.wants, hides: out.hides, voice: out.voice, updatedAt: Date.now() })
  } catch (e) { showError(e) }
  c.busy = false
  renderDeck(); saveState()
}

const pendingReads = new Set()
const flushReads = debounce(() => { pendingReads.forEach((c) => reread(c)); pendingReads.clear() }, 5000)
function rereadMentioned(text) {
  const lower = text.toLowerCase()
  for (const c of S.characters) {
    const first = c.name.toLowerCase().split(" ")[0]
    if (first.length > 2 && lower.includes(first)) pendingReads.add(c)
  }
  if (pendingReads.size) flushReads()
}

/* ------------------------------------------------------------------ key + start */

async function refreshKey() {
  try {
    const k = await call("keyStatus")
    hasKey = k.hasKey
    $("key-status").classList.toggle("ok", hasKey)
    $("key-status").title = hasKey ? `Settings (⌘,) · ${k.model} · key ${k.fingerprint}` : "Settings (⌘,) · no Claude key yet"
    renderAiButton()
  } catch (e) { showError(e) }
}
$("key-status").onclick = () => openSettings()
$("open-shelf").onclick = $("open-shelf-2").onclick = $("title").onclick = () => showWelcome()
window.addEventListener("focus", refreshKey)
window.atelierKeyChanged = refreshKey

$("page").hidden = true
refreshKey()

/* ------------------------------------------------------------------ form & length (pacing) */

const formChip = $("form-chip")
const formPanel = $("form-panel")

function renderForm() {
  const f = S.form
  if (!book || !f?.target) {
    formChip.textContent = "Set length"
    $("strip").hidden = true
    return
  }
  const p = P.position(book.chapters, S.current, f)
  formChip.textContent = `${f.label} · ${Math.min(999, p.pct).toFixed(0)}%`
  $("strip").hidden = false
  $("strip-fill").style.width = `${Math.min(100, p.pct)}%`
  const beats = P.STRUCTURES[f.structure]?.beats ?? []
  $("strip-ticks").innerHTML = beats.map(([pc, n]) => `<i style="left:${pc}%" class="${pc <= p.pct ? "done" : ""}" title="${esc(n)} · ${pc}%"></i>`).join("")
  const away = p.next ? Math.max(0, (p.next[0] / 100) * p.target - p.written) : 0
  $("strip-label").textContent = p.next
    ? `${p.written.toLocaleString("en-GB")} / ${p.target.toLocaleString("en-GB")} words · next: ${p.next[1].split(":")[0]} in ≈${Math.round(away).toLocaleString("en-GB")}`
    : `${p.written.toLocaleString("en-GB")} words · past the planned length`
}

function renderFormPanel() {
  const f = S.form ?? {}
  const presets = Object.entries(P.FORMS).map(([id, x]) =>
    `<button data-preset="${id}" class="${f.preset === id ? "on" : ""}">${esc(x.label)}<small>${x.unit === "pages" ? `${x.target} pages` : `${x.target.toLocaleString("en-GB")} words`}</small></button>`).join("")
  const unit = f.unit ?? "words"
  formPanel.innerHTML = `
    <h4>Length & form</h4>
    <div class="presets">${presets}</div>
    <label>Target <input type="number" min="100" step="${unit === "pages" ? 5 : 500}" id="f-target" value="${f.target ?? ""}"> <span>${unit}</span></label>
    ${unit === "pages" ? `<label>Words per page <input type="number" min="100" max="500" step="5" id="f-wpp" value="${f.wpp ?? 275}"> <span>≈ ${P.targetWords(f).toLocaleString("en-GB")} words</span></label>` : ""}
    <label>Structure <select id="f-structure">${Object.entries(P.STRUCTURES).map(([id, s]) => `<option value="${id}" ${f.structure === id ? "selected" : ""}>${esc(s.label)}</option>`).join("")}</select></label>
    <p class="hint-sm">Atelier keeps track of where you are and which beat comes next, so reveals land when they should. A clue rests about a tenth of the book before it pays off.</p>
    <div class="panel-actions">${f.target ? `<button class="chip" data-act="clear">No length</button>` : ""}<button class="chip strong" data-act="close">Done</button></div>`
}

formChip.onclick = () => {
  if (!book) return
  formPanel.hidden = !formPanel.hidden
  formChip.setAttribute("aria-expanded", String(!formPanel.hidden))
  if (!formPanel.hidden) renderFormPanel()
}
formPanel.addEventListener("click", (e) => {
  const preset = e.target.closest("[data-preset]")?.dataset.preset
  if (preset) {
    const x = P.FORMS[preset]
    S.form = { preset, label: x.label, target: x.target, unit: x.unit, wpp: x.wpp, structure: x.structure }
  }
  const act = e.target.dataset.act
  if (act === "clear") S.form = null
  if (act === "close" || act === "clear") { formPanel.hidden = true; formChip.setAttribute("aria-expanded", "false") }
  if (preset || act === "clear") { saveState(); renderForm(); if (!formPanel.hidden) renderFormPanel() }
})
formPanel.addEventListener("change", (e) => {
  if (!S.form) return
  if (e.target.id === "f-target") S.form.target = Math.max(1, Number(e.target.value) || S.form.target)
  if (e.target.id === "f-wpp") S.form.wpp = Math.max(100, Number(e.target.value) || 275)
  if (e.target.id === "f-structure") S.form.structure = e.target.value
  S.form.label = S.form.label ?? "Custom"
  saveState(); renderForm(); renderFormPanel()
})
const refreshPosition = debounce(renderForm, 400)
pageEl.addEventListener("input", refreshPosition)

/* ------------------------------------------------------------------ character sheet */

const sheetEl = $("sheet")
let sheetId = null
const sheetChar = () => S.characters.find((c) => c.id === sheetId)

/** A small arc line from the sheet's high/low points, for the card and the sheet. */
function arcPath(points, w, h, pad = 6) {
  const pts = [...(points ?? [])].filter((p) => Number.isFinite(+p.at)).sort((a, b) => a.at - b.at)
  const xy = pts.map((p) => [pad + (Math.min(100, Math.max(0, +p.at)) / 100) * (w - 2 * pad), h / 2 - (Math.max(-5, Math.min(5, +p.value || 0)) / 5) * (h / 2 - pad)])
  if (!xy.length) return { d: "", xy }
  let d = `M${xy[0][0]},${xy[0][1]}`
  for (let i = 1; i < xy.length; i++) {
    const [x0, y0] = xy[i - 1], [x1, y1] = xy[i], mx = (x0 + x1) / 2
    d += ` C${mx},${y0} ${mx},${y1} ${x1},${y1}`
  }
  return { d, xy }
}

function sheetSummary(c) {
  const s = c.sheet ?? {}
  const age = (s.ages ?? []).map((a) => a.age).filter(Boolean).join(" / ")
  const bits = [age, s.pronouns, s.arcType].filter(Boolean)
  const { d } = arcPath(s.arcPoints, 220, 34, 3)
  return (bits.length ? `<p class="sheet-line">${bits.map(esc).join(" · ")}</p>` : "")
    + (d ? `<svg class="arc-mini" viewBox="0 0 220 34" aria-hidden="true"><line x1="0" y1="17" x2="220" y2="17"/><path d="${d}"/></svg>` : "")
}

function openSheet(id) {
  sheetId = id
  sheetEl.hidden = false // visible first: text boxes size themselves from their content, which is 0 while hidden
  renderSheet()
  sheetEl.scrollTop = 0
}

function closeSheet() { sheetSave.flush(); saveState(); saveState.flush(); sheetEl.hidden = true; sheetId = null; renderDeck() }

function renderSheet() {
  const c = sheetChar()
  if (!c) return closeSheet()
  c.sheet ??= {}
  const s = c.sheet
  const ai = new Set(s.ai ?? [])
  const field = (key, label) => `
    <label class="sf ${ai.has(key) ? "suggested" : ""}"><span>${esc(label)}${ai.has(key) ? ` <em title="Suggested by Atelier from the text. Edit it to make it yours.">suggested</em>` : ""}</span>
      <textarea rows="1" data-k="${key}" placeholder="—">${esc(s[key] ?? "")}</textarea></label>`
  const sections = P.SHEET.map(([title, fields]) => `<section class="ss"><h3>${esc(title)}</h3>${fields.map(([k, l]) => field(k, l)).join("")}</section>`).join("")
  const ages = (s.ages ?? [])
  const pts = [...(s.arcPoints ?? [])].map((p, i) => ({ ...p, i })).sort((a, b) => a.at - b.at)
  const { d, xy } = arcPath(s.arcPoints, 640, 200, 14)
  const sorted = [...(s.arcPoints ?? [])].map((p, i) => ({ p, i })).filter(({ p }) => Number.isFinite(+p.at)).sort((a, b) => a.p.at - b.p.at)
  const pos = S.form?.target ? P.position(book.chapters, S.current, S.form).pct : null
  sheetEl.innerHTML = `
    <div class="sheet-head">
      <div>
        <span class="sheet-kicker">Character sheet · canon</span>
        <input class="sheet-name" data-top="name" value="${esc(c.name)}" aria-label="Name">
        <input class="sheet-role" data-top="role" value="${esc(c.role ?? "")}" placeholder="Role in the story" aria-label="Role">
      </div>
      <div class="sheet-tools">
        <button class="chip" data-act="fill" ${c.filling ? "disabled" : ""}>${c.filling ? "Reading the manuscript…" : "Suggest empty fields from the text"}</button>
        ${ai.size ? `<button class="chip" data-act="keep-ai" title="Make every suggested field yours">Keep ${ai.size} suggestion${ai.size === 1 ? "" : "s"}</button>` : ""}
        <span class="saved-label" data-saved>${savedLabel()}</span>
        <button class="chip strong" data-act="close">Done</button>
      </div>
    </div>
    <p class="sheet-note">Everything here is canon: Atelier never contradicts it. Fields Atelier suggests stay marked until you edit them.</p>
    <div class="sheet-grid">
      <section class="ss ages"><h3>Ages <small>a person can appear at several ages: childhood, now, a flash-forward</small></h3>
        ${ages.map((a, i) => `<div class="age-row" data-i="${i}"><input data-age="age" value="${esc(a.age ?? "")}" placeholder="age"><input data-age="when" value="${esc(a.when ?? "")}" placeholder="when / where (e.g. Dover, 2012)"><button class="x" data-act="age-del" aria-label="Remove age">×</button></div>`).join("")}
        <button class="chip" data-act="age-add">＋ age</button>
      </section>
      ${sections}
    </div>
    <section class="ss arc">
      <h3>Arc <small>where they should stand as the book goes on; Atelier moves them toward the next point and never jumps ahead</small></h3>
      <div class="arc-top">
        <label class="sf"><span>Kind of arc</span><select data-k="arcType"><option value="">—</option>${P.ARC_TYPES.map((t) => `<option ${s.arcType === t ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
        <label class="sf"><span>At the start</span><textarea rows="1" data-k="arcStart" placeholder="who they are when we meet them">${esc(s.arcStart ?? "")}</textarea></label>
        <label class="sf"><span>At the end</span><textarea rows="1" data-k="arcEnd" placeholder="who they are when we leave them">${esc(s.arcEnd ?? "")}</textarea></label>
      </div>
      <svg class="arc-chart" id="arc-chart" viewBox="0 0 640 200" role="img" aria-label="Arc: highs and lows across the book. Click to add a point.">
        <line class="mid" x1="14" y1="100" x2="626" y2="100"/>
        ${[25, 50, 75].map((p) => `<line class="grid" x1="${14 + p / 100 * 612}" y1="10" x2="${14 + p / 100 * 612}" y2="190"/>`).join("")}
        ${pos !== null ? `<line class="now" x1="${14 + Math.min(100, pos) / 100 * 612}" y1="6" x2="${14 + Math.min(100, pos) / 100 * 612}" y2="194"/><text class="now-t" x="${18 + Math.min(100, pos) / 100 * 612}" y="16">now ${pos.toFixed(0)}%</text>` : ""}
        <text class="axis" x="14" y="16">high</text><text class="axis" x="14" y="194">low</text>
        ${d ? `<path class="line" d="${d}"/>` : ""}
        ${sorted.map(({ p, i }, k) => `<g class="pt" data-i="${i}"><circle cx="${xy[k][0]}" cy="${xy[k][1]}" r="5"/><text x="${xy[k][0]}" y="${xy[k][1] + ((p.value || 0) >= 0 ? -10 : 18)}">${esc((p.label ?? "").slice(0, 28))}</text></g>`).join("")}
      </svg>
      <div class="arc-rows">
        ${pts.map((p) => `<div class="arc-row" data-i="${p.i}">
          <label>at <input type="number" min="0" max="100" data-pt="at" value="${p.at ?? 0}">%</label>
          <label>low <input type="range" min="-5" max="5" step="1" data-pt="value" value="${p.value ?? 0}"> high <b>${(p.value ?? 0) > 0 ? "+" : ""}${p.value ?? 0}</b></label>
          <input class="arc-label" data-pt="label" value="${esc(p.label ?? "")}" placeholder="what happens to them here">
          <button class="x" data-act="pt-del" aria-label="Remove point">×</button></div>`).join("") || `<p class="hint-sm">Click the chart to place a high or a low, or add one here.</p>`}
        <button class="chip" data-act="pt-add">＋ point</button>
      </div>
    </section>`
  sheetEl.querySelectorAll("textarea").forEach(autosize)
}

function autosize(t) { if (!t.offsetParent) return; t.style.height = "auto"; t.style.height = `${t.scrollHeight}px` }

const sheetSave = debounce(() => { saveState() }, 250)
const touched = (c, key) => { if (c.sheet.ai) c.sheet.ai = c.sheet.ai.filter((k) => k !== key) }

sheetEl.addEventListener("input", (e) => {
  const c = sheetChar()
  if (!c) return
  const t = e.target
  if (t.dataset.k) { c.sheet[t.dataset.k] = t.value; touched(c, t.dataset.k); if (t.tagName === "TEXTAREA") autosize(t); t.closest(".sf")?.classList.remove("suggested") }
  if (t.dataset.top) c[t.dataset.top] = t.value
  if (t.dataset.age) { const i = +t.closest(".age-row").dataset.i; c.sheet.ages[i][t.dataset.age] = t.value; touched(c, "ages") }
  if (t.dataset.pt) {
    const i = +t.closest(".arc-row").dataset.i
    c.sheet.arcPoints[i][t.dataset.pt] = t.dataset.pt === "label" ? t.value : Number(t.value)
    touched(c, "arcPoints")
    if (t.dataset.pt !== "label") { renderSheetKeepFocus(t) }
  }
  sheetSave()
})
sheetEl.addEventListener("change", (e) => {
  if (e.target.dataset.pt === "label" || e.target.dataset.k === "arcType") renderSheetKeepFocus(e.target)
})

/** Re-render (for the chart) and put the cursor back where it was. */
function renderSheetKeepFocus(t) {
  const sel = t.dataset.pt ? `.arc-row[data-i="${t.closest(".arc-row").dataset.i}"] [data-pt="${t.dataset.pt}"]` : `[data-k="${t.dataset.k}"]`
  const scroll = sheetEl.scrollTop
  renderSheet()
  sheetEl.scrollTop = scroll
  sheetEl.querySelector(sel)?.focus()
}

sheetEl.addEventListener("click", async (e) => {
  const c = sheetChar()
  if (!c) return
  const act = e.target.closest("[data-act]")?.dataset.act
  const svg = e.target.closest("#arc-chart")
  if (svg && !act && !e.target.closest(".pt")) {
    // click on the chart: a point at that place in the book, that high or low
    const pt = svg.createSVGPoint()
    pt.x = e.clientX; pt.y = e.clientY
    const { x, y } = pt.matrixTransform(svg.getScreenCTM().inverse()) // screen → chart units, whatever the scaling
    const at = Math.round(Math.max(0, Math.min(100, ((x - 14) / 612) * 100)))
    const value = Math.round(Math.max(-5, Math.min(5, ((100 - y) / 86) * 5)))
    ;(c.sheet.arcPoints ??= []).push({ at, value, label: "" })
    renderSheet(); saveState()
    sheetEl.querySelector(`.arc-row[data-i="${c.sheet.arcPoints.length - 1}"] .arc-label`)?.focus()
    return
  }
  if (act === "close") return closeSheet()
  if (act === "keep-ai") { c.sheet.ai = []; renderSheet(); saveState() }
  if (act === "age-add") { (c.sheet.ages ??= []).push({ age: "", when: "" }); renderSheet(); saveState(); sheetEl.querySelector(".age-row:last-of-type input")?.focus() }
  if (act === "age-del") { c.sheet.ages.splice(+e.target.closest(".age-row").dataset.i, 1); renderSheet(); saveState() }
  if (act === "pt-add") { (c.sheet.arcPoints ??= []).push({ at: Math.round(S.form?.target ? P.position(book.chapters, S.current, S.form).pct : 50), value: 0, label: "" }); renderSheet(); saveState() }
  if (act === "pt-del") { c.sheet.arcPoints.splice(+e.target.closest(".arc-row").dataset.i, 1); renderSheet(); saveState() }
  if (act === "fill") fillSheet(c)
})
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !sheetEl.hidden) closeSheet() })

async function fillSheet(c) {
  c.filling = true
  renderSheet()
  try {
    const out = P.parseJSON(await generate(P.fillSheet({ chapters: book.chapters, currentFile: S.current, character: c, world: S.world })))
    const s = c.sheet
    const ai = new Set(s.ai ?? [])
    for (const [k] of P.SHEET_FIELDS) if (typeof out?.[k] === "string" && out[k].trim() && !s[k]?.trim()) { s[k] = out[k].trim(); ai.add(k) }
    for (const k of ["arcType", "arcStart", "arcEnd"]) if (typeof out?.[k] === "string" && out[k].trim() && !s[k]) { s[k] = out[k].trim(); ai.add(k) }
    if (Array.isArray(out?.ages) && !(s.ages ?? []).some((a) => a.age || a.when)) { s.ages = out.ages.map((a) => ({ age: String(a.age ?? ""), when: String(a.when ?? "") })); ai.add("ages") }
    s.ai = [...ai]
  } catch (e) { showError(e) }
  delete c.filling
  if (sheetId === c.id) renderSheet()
  saveState()
}

/* ------------------------------------------------------------------ story time: chips, pill, dial */

function timeChip(label) {
  const t = P.parseTime(label)
  const what = t.kind === "return" ? "⟳ back to the main line"
    : t.kind === "back" ? `⟲ ${P.humanTime(t.hours)} earlier · flashback`
    : t.kind === "forward" ? (t.hours ? `⟳ ${P.humanTime(t.hours)} later` : "⟳ the same moment")
    : "⟳"
  return t.note ? `${what} · ${t.note}` : what
}

const pill = $("time-pill")
const dialEl = $("dial")
let dial = null // { mode: "insert"|"edit", i, idx, amount, unit, dir, note }

document.addEventListener("selectionchange", () => {
  const sel = getSelection()
  const node = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0).startContainer : null
  const block = (node?.nodeType === 1 ? node : node?.parentElement)?.closest(".page .block:not(.time)")
  if (!block || !dialEl.hidden) { pill.hidden = true; return }
  const r = sel.getRangeAt(0).getBoundingClientRect()
  pill.style.left = `${Math.min(innerWidth - 90, r.right + 6)}px`
  pill.style.top = `${Math.max(70, r.top - 30)}px`
  pill.dataset.i = block.dataset.i
  pill.hidden = false
})
pill.addEventListener("mousedown", (e) => { e.preventDefault(); openDial({ mode: "insert", i: Number(pill.dataset.i) }, pill.getBoundingClientRect()) })
pageEl.addEventListener("click", (e) => {
  const chip = e.target.closest(".block.time")
  if (chip) openDial({ mode: "edit", i: Number(chip.dataset.i), ...fromLabel(doc.blocks[Number(chip.dataset.i)].display) }, chip.getBoundingClientRect())
})

/** Parses a stored label back into the dial's state. */
function fromLabel(label) {
  const t = P.parseTime(label)
  const m = String(label).split("|")[0].match(/(\d+(?:\.\d+)?)\s*(minute|hour|day|week|month|year)/i)
  const dir = t.kind === "return" ? "return" : t.kind === "back" ? "back" : "forward"
  return { dir, amount: m ? Number(m[1]) : 0, unit: m ? m[2].toLowerCase() : "day", note: t.note ?? "" }
}

/** The gear's notches: index 0 is "same moment", ±1… walk out through TIME_STEPS. */
function stepToTime(idx) {
  const s = P.TIME_STEPS[Math.min(P.TIME_STEPS.length - 1, Math.abs(idx))]
  const m = s.match(/(\d+)\s*(minute|hour|day|week|month|year)/)
  return { dir: idx < 0 ? "back" : "forward", amount: m ? Number(m[1]) : 0, unit: m ? m[2] : "day" }
}

function dialLabel(d) {
  if (d.dir === "return") return "return" + (d.note ? ` | ${d.note}` : "")
  const core = d.amount ? `${d.dir === "back" ? "−" : "+"}${d.amount} ${d.unit}${d.amount === 1 ? "" : "s"}` : "same moment"
  return core + (d.note ? ` | ${d.note}` : "")
}

function openDial(d, near) {
  dial = { idx: 0, amount: 0, unit: "day", dir: "forward", note: "", ...d }
  if (d.mode === "insert") Object.assign(dial, stepToTime(5)) // a day later is the commonest jump
  pill.hidden = true
  dialEl.hidden = false
  dialEl.style.left = `${Math.min(innerWidth - 340, Math.max(12, near.left))}px`
  dialEl.style.top = `${Math.min(innerHeight - 420, near.bottom + 8)}px`
  renderDial()
}

function closeDial() { dialEl.hidden = true; dial = null }

function renderDial() {
  if (!dial) return
  // the gear's angle follows the current amount, so turning feels continuous
  const steps = P.TIME_STEPS
  const near = steps.findIndex((s) => { const t = stepToTime(steps.indexOf(s)); return t.amount === dial.amount && t.unit === dial.unit })
  const idx = dial.dir === "return" ? 0 : (near < 0 ? dial.idx : near) * (dial.dir === "back" ? -1 : 1)
  dial.idx = idx
  const teeth = Array.from({ length: 24 }, (_, k) => `<rect x="-3" y="-78" width="6" height="12" rx="1" transform="rotate(${k * 15})"/>`).join("")
  const shown = dial.dir === "return" ? "back to the main line" : timeChip(dialLabel({ ...dial, note: "" })).replace(/^[⟳⟲] /, "")
  dialEl.innerHTML = `
    <div class="dial-head"><span>Story time</span><span>${dial.mode === "edit" ? "change this jump" : "before the selected passage"}</span></div>
    <svg class="gear" id="gear" viewBox="-90 -90 180 180" aria-label="Turn to set the jump. Clockwise: later. Counter-clockwise: a flashback.">
      <g class="gear-body" style="transform: rotate(${idx * 20}deg)">
        ${teeth}<circle r="68" class="rim"/><circle r="50" class="inner"/><line x1="0" y1="-66" x2="0" y2="-50" class="hand"/>
      </g>
      <text class="gear-dir" y="-18">${dial.dir === "back" ? "earlier" : dial.dir === "return" ? "" : idx ? "later" : ""}</text>
      <text class="gear-val" y="8">${esc(shown)}</text>
      <text class="gear-hint" y="30">drag · scroll</text>
    </svg>
    <div class="dial-exact">
      <select id="d-dir"><option value="forward" ${dial.dir === "forward" ? "selected" : ""}>later</option><option value="back" ${dial.dir === "back" ? "selected" : ""}>earlier (flashback)</option><option value="return" ${dial.dir === "return" ? "selected" : ""}>back to the main line</option></select>
      ${dial.dir === "return" ? "" : `<input type="number" id="d-amount" min="0" step="1" value="${dial.amount}"><select id="d-unit">${["minute", "hour", "day", "week", "month", "year"].map((u) => `<option ${dial.unit === u ? "selected" : ""}>${u}</option>`).join("")}</select>`}
    </div>
    <input class="dial-note" id="d-note" placeholder="when or where (optional): March 2033, Dover…" value="${esc(dial.note)}">
    <div class="panel-actions">${dial.mode === "edit" ? `<button class="chip danger" data-act="remove">Remove</button>` : ""}<button class="chip" data-act="cancel">Cancel</button><button class="chip strong" data-act="set">Set</button></div>`
}

function turnGear(idx) {
  idx = Math.max(-(P.TIME_STEPS.length - 1), Math.min(P.TIME_STEPS.length - 1, idx))
  Object.assign(dial, stepToTime(idx), { idx })
  renderDial()
}

let gearDrag = null
dialEl.addEventListener("pointerdown", (e) => {
  const g = e.target.closest("#gear")
  if (!g || !dial) return
  const r = g.getBoundingClientRect()
  const angle = (ev) => Math.atan2(ev.clientY - (r.top + r.height / 2), ev.clientX - (r.left + r.width / 2)) * 180 / Math.PI
  gearDrag = { start: angle(e), idx: dial.idx, angle }
  g.setPointerCapture(e.pointerId)
})
dialEl.addEventListener("pointermove", (e) => {
  if (!gearDrag || !dial) return
  let delta = gearDrag.angle(e) - gearDrag.start
  if (delta > 180) delta -= 360
  if (delta < -180) delta += 360
  const idx = gearDrag.idx + Math.round(delta / 20)
  if (idx !== dial.idx) { if (dial.dir === "return") dial.dir = "forward"; turnGear(idx); gearDrag.start += (idx - gearDrag.idx) * 20; gearDrag.idx = idx }
})
dialEl.addEventListener("pointerup", () => { gearDrag = null })
dialEl.addEventListener("wheel", (e) => {
  if (!e.target.closest("#gear") || !dial) return
  e.preventDefault()
  if (dial.dir === "return") dial.dir = "forward"
  turnGear(dial.idx + (e.deltaY > 0 ? 1 : -1))
}, { passive: false })
dialEl.addEventListener("change", (e) => {
  if (!dial) return
  if (e.target.id === "d-dir") dial.dir = e.target.value
  if (e.target.id === "d-amount") dial.amount = Math.max(0, Number(e.target.value) || 0)
  if (e.target.id === "d-unit") dial.unit = e.target.value
  renderDial()
})
dialEl.addEventListener("input", (e) => { if (dial && e.target.id === "d-note") dial.note = e.target.value.replace(/\|/g, "/") })
dialEl.addEventListener("click", (e) => {
  const act = e.target.dataset.act
  if (act === "cancel") closeDial()
  if (act === "set" || act === "remove") { applyTime(act === "remove" ? null : dialLabel(dial)); closeDial() }
})
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !dialEl.hidden) closeDial() })

/** Inserts, changes or removes a time marker block, keeping an editable paragraph at the end. */
function applyTime(label) {
  const c = chapter()
  if (!c || !dial) return
  const i = dial.i
  if (dial.mode === "insert" && label) { doc.blocks.splice(i, 0, B.parse(B.timeMark(label))); doc.seps.splice(i, 0, "\n\n") }
  else if (dial.mode === "edit" && label) doc.blocks[i] = B.parse(B.timeMark(label))
  else if (dial.mode === "edit") { doc.blocks.splice(i, 1); doc.seps.splice(i, 1) }
  if (doc.blocks.at(-1).kind !== "para") { doc.seps[doc.blocks.length - 1] = "\n\n"; doc.blocks.push(B.parse("")) }
  c.text = B.join(doc)
  $("save-state").textContent = "…"
  saveChapter()
  renderText()
}

/* ------------------------------------------------------------------ the book's arc */

const arcEl = $("arc")
const W = 900, H = 260, PAD = 18
const ax = (at) => PAD + (Math.min(100, Math.max(0, at)) / 100) * (W - 2 * PAD)
const ay = (v) => H / 2 - (Math.max(-5, Math.min(5, v || 0)) / 5) * (H / 2 - PAD - 10)

$("open-arc").onclick = () => { if (book) { arcEl.hidden = false; renderArc(); arcEl.scrollTop = 0 } }
function closeArc() { saveState(); saveState.flush(); arcEl.hidden = true }

function renderArc() {
  S.plot ??= []
  const f = S.form
  const s = P.STRUCTURES[f?.structure] ?? P.STRUCTURES["three-act"]
  const pos = f?.target ? P.position(book.chapters, S.current, f) : null
  const pts = S.plot.map((p, i) => ({ ...p, i })).sort((a, b) => a.at - b.at)
  const accepted = pts.filter((p) => !p.suggested)
  const { d } = arcPath(accepted, W, H, PAD)
  const line = accepted.length ? accepted.map((p, k) => `${k ? "L" : "M"}${ax(p.at)},${ay(p.value)}`).join(" ") : ""
  const tl = P.timeline(book.chapters)
  arcEl.innerHTML = `
    <div class="sheet-head">
      <div><span class="sheet-kicker">The book · ${esc(book.name)}</span><h2 class="arc-title">Story arc</h2></div>
      <div class="sheet-tools">
        <label class="arc-structure">Structure <select id="arc-structure" ${f ? "" : "disabled"}>${Object.entries(P.STRUCTURES).map(([id, x]) => `<option value="${id}" ${f?.structure === id ? "selected" : ""}>${esc(x.label)}</option>`).join("")}</select></label>
        <button class="chip" data-act="suggest" ${S.plotBusy ? "disabled" : ""}>${S.plotBusy ? "Thinking…" : "Suggest what happens at each beat"}</button>
        <span class="saved-label" data-saved>${savedLabel()}</span>
        <button class="chip strong" data-act="close">Done</button>
      </div>
    </div>
    <p class="sheet-note">${f ? `${esc(f.label)} · ${pos.written.toLocaleString("en-GB")} of ${pos.target.toLocaleString("en-GB")} words (${pos.pct.toFixed(0)}%).` : `<button class="chip inline" data-act="form">Set a length</button> to place points against the real book.`} Click the chart to plant a high or a low and write what happens. Your points steer Atelier from the next sentence on. Suggestions stay dashed and steer nothing until you keep them.</p>
    <svg class="arc-chart book" id="book-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="The book's arc. Click to add a plot point.">
      <line class="mid" x1="${PAD}" y1="${H / 2}" x2="${W - PAD}" y2="${H / 2}"/>
      ${s.beats.map(([pc, n], k) => `<g class="beat"><line x1="${ax(pc)}" y1="${PAD}" x2="${ax(pc)}" y2="${H - PAD}"/><text x="${Math.max(PAD + 60, Math.min(W - PAD - 60, ax(pc)))}" y="${H - PAD - 6 - (k % 3) * 15}">${esc(n.split(":")[0])}</text></g>`).join("")}
      ${pos ? `<line class="now" x1="${ax(pos.pct)}" y1="6" x2="${ax(pos.pct)}" y2="${H - 6}"/><text class="now-t" x="${ax(pos.pct) + 4}" y="14">now</text>` : ""}
      <text class="axis end" x="${W - PAD}" y="14">high</text><text class="axis end" x="${W - PAD}" y="${H - 4}">low</text>
      ${d ? `<path class="line" d="${d}"/>` : line ? `<path class="line" d="${line}"/>` : ""}
      ${pts.map((p) => `<g class="pt ${p.suggested ? "sugg" : ""}" data-i="${p.i}"><circle cx="${ax(p.at)}" cy="${ay(p.value)}" r="6"/><text x="${ax(p.at)}" y="${ay(p.value) + ((p.value || 0) >= 0 ? -12 : 20)}">${esc((p.text ?? "").slice(0, 34))}${(p.text ?? "").length > 34 ? "…" : ""}</text></g>`).join("")}
    </svg>
    <div class="plot-rows">
      ${pts.map((p) => `<div class="plot-row ${p.suggested ? "sugg" : ""}" data-i="${p.i}">
        <label>at <input type="number" min="0" max="100" data-pp="at" value="${p.at}">%</label>
        <label>low <input type="range" min="-5" max="5" step="1" data-pp="value" value="${p.value ?? 0}"> high</label>
        <textarea rows="1" data-pp="text" placeholder="What happens here. “Clara finds out the letter was never sent.”">${esc(p.text ?? "")}</textarea>
        ${p.suggested ? `<button class="chip" data-act="accept" title="Keep this; it will steer Atelier">Keep</button>` : `<span class="plot-src">${p.beat ? esc(p.beat.split(":")[0]) : "yours"}</span>`}
        <button class="x" data-act="pp-del" aria-label="Remove point">×</button></div>`).join("") || `<p class="hint-sm">No points yet.</p>`}
      <button class="chip" data-act="pp-add">＋ point</button>
    </div>
    <section class="ss timeline"><h3>Story time <small>To mark a jump in time: select a passage in the story, then press ⟳ time.</small></h3>
      ${tl.length ? tl.map((t) => `<button class="tl-row" data-file="${esc(t.file)}"><span class="tl-ch">${esc(t.file.replace(/\.md$/, ""))}</span><span class="tl-chip">${esc(timeChip(t.label))}</span><span class="tl-clock">${t.back ? `${P.humanTime(t.back)} before the main line` : `main line +${P.humanTime(t.clock)}`}</span></button>`).join("") : `<p class="hint-sm">No time jumps marked yet. The book reads as one continuous time.</p>`}
    </section>`
  arcEl.querySelectorAll("textarea").forEach(autosize)
}

const arcSave = debounce(() => saveState(), 250)
arcEl.addEventListener("input", (e) => {
  const row = e.target.closest(".plot-row")
  if (!row || !e.target.dataset.pp) return
  const p = S.plot[Number(row.dataset.i)]
  const k = e.target.dataset.pp
  p[k] = k === "text" ? e.target.value : Number(e.target.value)
  if (k === "text") autosize(e.target)
  arcSave()
})
arcEl.addEventListener("change", (e) => {
  if (e.target.id === "arc-structure" && S.form) { S.form.structure = e.target.value; saveState(); renderForm(); return renderArc() }
  if (e.target.dataset.pp) { const scroll = arcEl.scrollTop; renderArc(); arcEl.scrollTop = scroll }
})
arcEl.addEventListener("click", async (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act
  if (act === "form") { closeArc(); return formChip.click() }
  const svg = e.target.closest("#book-chart")
  if (svg && !e.target.closest(".pt")) {
    const pt = svg.createSVGPoint()
    pt.x = e.clientX; pt.y = e.clientY
    const { x, y } = pt.matrixTransform(svg.getScreenCTM().inverse())
    S.plot.push({ id: uid(), at: Math.round(((x - PAD) / (W - 2 * PAD)) * 100), value: Math.round(((H / 2 - y) / (H / 2 - PAD - 10)) * 5), text: "" })
    renderArc(); saveState()
    arcEl.querySelector(`.plot-row[data-i="${S.plot.length - 1}"] textarea`)?.focus()
    return
  }
  const row = e.target.closest(".plot-row")
  if (act === "close") return closeArc()
  if (act === "pp-add") { S.plot.push({ id: uid(), at: Math.round(S.form?.target ? P.position(book.chapters, S.current, S.form).pct : 50), value: 0, text: "" }); renderArc(); saveState() }
  if (act === "pp-del") { S.plot.splice(Number(row.dataset.i), 1); renderArc(); saveState() }
  if (act === "accept") { delete S.plot[Number(row.dataset.i)].suggested; renderArc(); saveState() }
  if (act === "suggest") suggestPlot()
  const tl = e.target.closest(".tl-row")
  if (tl) { S.current = tl.dataset.file; closeArc(); resetTakes(); renderChapters(); renderText(); renderForm(); saveState() }
})
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !arcEl.hidden && dialEl.hidden) closeArc() })

async function suggestPlot() {
  S.plotBusy = true
  renderArc()
  try {
    const out = P.parseJSON(await generate(P.suggestPlot({ chapters: book.chapters, currentFile: S.current, world: S.world, characters: S.characters, form: S.form, plot: S.plot, ledger: S.ledger, learn: S.learn, digest: S.digest })))
    S.plot = S.plot.filter((p) => !p.suggested) // a new round replaces the old suggestions
    for (const p of out?.points ?? []) {
      if (!p.text) continue
      S.plot.push({ id: uid(), at: Math.max(0, Math.min(100, Math.round(+p.at || 0))), value: Math.max(-5, Math.min(5, Math.round(+p.value || 0))), text: String(p.text), beat: p.beat ? String(p.beat) : "", suggested: true })
    }
  } catch (e) { showError(e) }
  delete S.plotBusy
  saveState()
  if (!arcEl.hidden) renderArc()
}

/* ------------------------------------------------------------------ learning: signals and background learners */

/**
 * Every passage you keep from the AI is remembered with the text just before it (and, once you write on,
 * just after it). If you later rewrite it, the two anchors find your version, and the difference is a
 * lesson about your taste. Passages you leave alone teach nothing and are forgotten after a while.
 */
function noteKept(kept) {
  const c = chapter()
  if (!c || !kept.trim()) return
  const L = S.learn
  L.kept ??= []
  const text = endText(c)
  const end = text.length
  const start = end - kept.length
  const last = L.kept.at(-1)
  if (last && !last.done && last.file === c.file && last.end === start) { last.text += kept; last.end = end } // consecutive keeps form one passage
  else L.kept.push({ id: uid(), file: c.file, text: kept, pre: text.slice(Math.max(0, start - 60), start), post: null, end, at: Date.now() })
  if (L.kept.length > 60) L.kept = L.kept.slice(-60)
  L.keptWords = (L.keptWords ?? 0) + P.countWords(kept)
  const day = (S.stats.days ??= {})[today()] ??= { w: 0, ai: 0 }
  day.ai += P.countWords(kept)
  saveState()
  learnSoon()
}

/** Finds kept passages the author has since rewritten. Returns [{ai, final}] and marks them done. */
function findEdits() {
  const out = []
  for (const r of S.learn.kept ?? []) {
    if (r.done) continue
    const c = book.chapters.find((x) => x.file === r.file)
    if (!c) { r.done = true; continue }
    const t = c.text
    const at = t.indexOf(r.text)
    if (at >= 0) {
      if (!r.post) { const after = t.slice(at + r.text.length, at + r.text.length + 60); if (after.trim().length >= 25) r.post = after }
      if (Date.now() - r.at > 6 * 3600e3) r.done = true // left alone for hours: it was right as it was
      continue
    }
    r.done = true
    const a = r.pre ? t.indexOf(r.pre) : -1
    if (a < 0 || !r.post) continue
    const from = a + r.pre.length
    const to = t.indexOf(r.post, from)
    if (to <= from) continue
    const final = t.slice(from, to)
    if (final.length > r.text.length * 3 || P.similarity(final, r.text) > 0.95 && Math.abs(final.length - r.text.length) < 8) continue
    out.push({ ai: r.text.trim(), final: final.trim() })
  }
  return out
}

let learning = false
const learnSoon = debounce(() => learn(), 20000) // after 20 s of quiet

async function learn({ force = false } = {}) {
  if (learning || !book || (!hasKey && window.webkit)) return
  learning = true
  const L = S.learn
  try {
    // 1. your edits → stated preferences (CIPHER-style)
    for (const e of findEdits()) {
      const pref = (await generate(P.editPreference(e))).trim()
      if (pref && !/^none\b/i.test(pref) && !(L.prefs ?? []).some((p) => P.similarity(p.text, pref) > 0.8)) {
        (L.prefs ??= []).push({ id: uid(), text: pref.replace(/^["“]|["”]$/g, ""), at: Date.now(), example: e })
      }
    }
    // 2. enough new observations → rewrite the profile
    const fresh = (L.prefs ?? []).filter((p) => !p.distilled)
    if (fresh.length >= 6 || (force && fresh.length)) await distill()
    // 3. the current chapter's memory, when it has changed
    await ledgerFor(chapter(), force)
    // 4. new facts from newly written text, proposed for review
    await proposeFacts(force)
    // 5. the story digest, when anything it condenses has changed
    await refreshDigest(force)
  } catch (e) { console.warn("learning paused:", e.message) }
  learning = false
  saveState()
  renderMemoryBadge()
  if (!$("memory").hidden) renderMemory()
}

async function distill() {
  const L = S.learn
  const fresh = (L.prefs ?? []).filter((p) => !p.distilled)
  const profile = (await generate(P.distillProfile({ prefs: fresh, profile: L.profile }))).trim()
  if (profile) { L.profile = profile; fresh.forEach((p) => (p.distilled = true)); L.distilledAt = Date.now() }
}

const hash = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h }

async function ledgerFor(c, force) {
  if (!c || c.text.length < 400) return
  const h = hash(c.text)
  const old = S.ledger[c.file]
  if (old && old.hash === h) return
  // small changes don't need a new summary; rewrite after ~1,500 new characters or on request
  if (old && !force && Math.abs(c.text.length - (old.len ?? 0)) < 1500) return
  const before = []
  for (const x of book.chapters) { if (x.file === c.file) break; before.push(x.file) }
  const out = P.parseJSON(await generate(P.chapterLedger({ file: c.file, text: c.text.slice(-60000), earlier: P.ledgerText(book.chapters, S.ledger, before).slice(-6000) })))
  if (out?.summary) S.ledger[c.file] = { ...out, hash: h, len: c.text.length, at: Date.now() }
}

async function proposeFacts(force) {
  const c = chapter()
  if (!c) return
  const L = S.learn
  L.factsMark ??= {}
  const mark = L.factsMark[c.file] ?? 0
  const text = c.text
  if (mark > text.length) L.factsMark[c.file] = text.length
  if (text.length - mark < (force ? 200 : 900)) return
  const segment = text.slice(Math.max(0, mark - 200), text.length)
  const req = P.extractFacts({ segment, world: S.world, characters: S.characters })
  const samples = await Promise.all([0, 1, 2].map(() => generate(req).then((t) => P.parseJSON(t)?.facts ?? []).catch(() => [])))
  const agreed = P.agreedFacts(samples)
  L.pending ??= []
  L.rejected ??= []
  for (const f of agreed) {
    const line = `${f.about ? `${f.about}: ` : ""}${f.fact}`
    const seen = [...S.world.map((w) => w.text), ...L.pending.map((p) => p.text), ...L.rejected]
    if (!seen.some((s) => P.similarity(s, line) >= 0.6)) L.pending.push({ id: uid(), text: line, file: c.file, at: Date.now() })
  }
  L.factsMark[c.file] = text.length
}

async function runAudit() {
  S.learn.auditBusy = true
  if (!$("memory").hidden) renderMemory()
  try {
    const pos = S.form?.target ? P.position(book.chapters, S.current, S.form) : null
    const out = P.parseJSON(await generate(P.clueAudit({ ledger: P.ledgerText(book.chapters, S.ledger, book.chapters.map((c) => c.file)) || "(no chapter memory yet)", world: S.world, pos })))
    S.learn.audit = { at: Date.now(), items: (out?.items ?? []).map((i) => ({ ...i, key: uid() })) }
  } catch (e) { showError(e) }
  delete S.learn.auditBusy
  saveState(); renderMemoryBadge()
  if (!$("memory").hidden) renderMemory()
}

pageEl.addEventListener("input", () => learnSoon())

/* ------------------------------------------------------------------ memory view */

const memEl = $("memory")
$("open-memory").onclick = () => { if (book) { memEl.hidden = false; renderMemory(); memEl.scrollTop = 0 } }
function closeMemory() { saveState(); saveState.flush(); memEl.hidden = true }

function renderMemoryBadge() {
  const n = (S.learn?.pending?.length ?? 0) + (S.learn?.audit?.items?.length ?? 0)
  const b = $("memory-badge")
  b.hidden = !n
  b.textContent = n
}

function renderMemory() {
  const L = S.learn
  const pending = L.pending ?? []
  const top = pending[0]
  const prefs = [...(L.prefs ?? [])].reverse()
  const when = (t) => (t ? new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "never")
  const chapters = book.chapters.filter((c) => S.ledger[c.file])
  memEl.innerHTML = `
    <div class="sheet-head">
      <div><span class="sheet-kicker">The book · ${esc(book.name)}</span><h2 class="arc-title">Memory</h2></div>
      <div class="sheet-tools">
        <button class="chip" data-act="learn" ${learning ? "disabled" : ""}>${learning ? "Learning…" : "Learn now"}</button>
        <span class="saved-label" data-saved>${savedLabel()}</span>
        <button class="chip strong" data-act="close">Done</button>
      </div>
    </div>
    <p class="sheet-note">Atelier learns quietly while you write: from how you rewrite its drafts, and from what your chapters establish. Nothing it learns changes the book until you keep it here.</p>

    <div class="mem-grid">
      <section class="ss facts"><h3>Facts to review <small>${pending.length ? `${pending.length} waiting · ← no · keep →` : "new facts appear here as you write"}</small></h3>
        <div class="fact-stack" id="fact-stack" tabindex="0" aria-label="Facts to review. Left arrow: no. Right arrow: keep.">
          ${pending.slice(0, 3).reverse().map((f, k, arr) => `<article class="fact-card ${f === top ? "first" : ""}" data-id="${esc(f.id)}" style="--k:${arr.length - 1 - k}">
            <span class="fact-from">from ${esc(f.file.replace(/\.md$/, ""))}</span><p>${esc(f.text)}</p>
            <span class="swipe-word no">no</span><span class="swipe-word keep">keep</span></article>`).join("") || `<p class="hint-sm">Nothing to review.</p>`}
        </div>
        ${top ? `<div class="fact-actions"><button class="chip" data-act="fact-no">← No</button><button class="chip strong" data-act="fact-keep">Keep →</button></div><div class="fact-answer">${top.answered ? `<p class="hint-sm">Rewritten from your answer. Keep it, or answer again.</p>` : ""}${answerBox("fact", top.id)}</div>` : ""}
      </section>

      <section class="ss taste"><h3>Your taste <small>learned from ${(L.prefs ?? []).length} of your edits · rewritten ${when(L.distilledAt)}</small></h3>
        <label class="sf"><span>Profile (yours to edit; Atelier follows it)</span>
          <textarea id="mem-profile" rows="4" placeholder="Empty until Atelier has seen you rewrite a few of its drafts. You can also write your own rules: “Never explain a feeling the image carries.”">${esc(L.profile ?? "")}</textarea></label>
        <div class="pref-list">${prefs.slice(0, 12).map((p) => `<div class="pref ${p.distilled ? "done" : ""}" data-id="${esc(p.id)}"><span>${esc(p.text)}</span>${p.example ? `<details><summary>the edit</summary><p class="ex-ai">${esc(p.example.ai.slice(0, 300))}</p><p class="ex-final">${esc(p.example.final.slice(0, 300))}</p></details>` : ""}<button class="x" data-act="pref-del" aria-label="Forget this">×</button></div>`).join("") || `<p class="hint-sm">Keep a Live suggestion or a take, then rewrite it your way: that's how Atelier learns.</p>`}</div>
        ${(L.prefs ?? []).some((p) => !p.distilled) ? `<button class="chip" data-act="distill">Rewrite the profile now</button>` : ""}
      </section>

      <section class="ss audit"><h3>Clue audit <small>${L.audit ? `checked ${when(L.audit.at)}` : "runs when you start a new chapter"}</small></h3>
        ${(L.audit?.items ?? []).map((i) => { const w = S.world.find((x) => x.id === i.id); return `<div class="audit-item k-${esc(i.kind ?? "")}" data-key="${esc(i.key)}"><span class="audit-kind">${esc(i.kind ?? "")}</span><p>${esc(i.note ?? "")}${w ? `<small>${esc(w.text.slice(0, 90))}</small>` : ""}</p><button class="x" data-act="audit-del" aria-label="Dismiss">×</button></div>` }).join("") || `<p class="hint-sm">No open items.</p>`}
        <button class="chip" data-act="audit" ${L.auditBusy ? "disabled" : ""}>${L.auditBusy ? "Auditing…" : "Audit clues now"}</button>
      </section>

      <section class="ss digest"><h3>Story digest <small>${S.digest?.text ? `${digestIsFresh() ? "current" : "out of date, rewriting soon"} · ${when(S.digest.at)} · .atelier/digest.md` : "written once the book has notes, characters or chapters"}</small></h3>
        ${S.digest?.text ? `<div class="digest-text">${esc(S.digest.text)}</div>` : ""}
        <button class="chip" data-act="digest" ${S.learn.digestBusy ? "disabled" : ""}>${S.learn.digestBusy ? "Writing…" : "Rewrite the digest now"}</button>
      </section>

      <section class="ss chapters-mem"><h3>Chapter memory <small>what Atelier remembers when a chapter no longer fits in its window</small></h3>
        ${chapters.map((c) => { const l = S.ledger[c.file]; return `<div class="ch-mem"><h4>${esc(c.file.replace(/\.md$/, ""))} <small>${when(l.at)}</small></h4><p>${esc(l.summary)}</p>${l.threads?.length ? `<p class="mem-sub">open: ${l.threads.map(esc).join(" · ")}</p>` : ""}${l.promises?.length ? `<p class="mem-sub">promised: ${l.promises.map(esc).join(" · ")}</p>` : ""}</div>` }).join("") || `<p class="hint-sm">Chapters are remembered once they have some length. “Learn now” remembers the open chapter.</p>`}
      </section>
    </div>`
  memEl.querySelectorAll("textarea").forEach(autosize)
}

function decideFact(keep) {
  const L = S.learn
  const f = L.pending?.[0]
  if (!f) return
  const card = memEl.querySelector(`.fact-card[data-id="${esc(f.id)}"]`)
  card?.classList.add(keep ? "gone-right" : "gone-left")
  L.pending.shift()
  if (keep) S.world.unshift({ id: uid(), type: "fact", text: f.text, active: true, source: "learned" })
  else (L.rejected ??= []).push(f.text)
  saveState(); renderMemoryBadge()
  setTimeout(() => { renderMemory(); renderWorld(); memEl.querySelector("#fact-stack")?.focus() }, 260)
}

memEl.addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act
  const L = S.learn
  if (act === "close") closeMemory()
  if (act === "learn") { learn({ force: true }); setTimeout(renderMemory, 50) }
  if (act === "fact-keep") decideFact(true)
  if (act === "fact-no") decideFact(false)
  if (act === "distill") distill().then(() => { saveState(); renderMemory() }).catch(showError)
  if (act === "audit") runAudit()
  if (act === "digest") refreshDigest(true, true).then(() => { saveState(); renderMemory() })
  if (act === "pref-del") { L.prefs = L.prefs.filter((p) => p.id !== e.target.closest(".pref").dataset.id); saveState(); renderMemory() }
  if (act === "audit-del") { L.audit.items = L.audit.items.filter((i) => i.key !== e.target.closest(".audit-item").dataset.key); saveState(); renderMemoryBadge(); renderMemory() }
})
memEl.addEventListener("input", (e) => {
  if (e.target.id === "mem-profile") { S.learn.profile = e.target.value; S.learn.profileEdited = true; autosize(e.target); saveState() }
})
memEl.addEventListener("keydown", (e) => {
  if (e.target.id !== "fact-stack") return
  if (e.key === "ArrowRight") { e.preventDefault(); decideFact(true) }
  if (e.key === "ArrowLeft") { e.preventDefault(); decideFact(false) }
})
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !memEl.hidden) closeMemory() })

// swipe: drag the top card past ~110 px either way
let swipe = null
memEl.addEventListener("pointerdown", (e) => {
  const card = e.target.closest(".fact-card.first")
  if (!card) return
  swipe = { card, x: e.clientX }
  card.setPointerCapture(e.pointerId)
  card.classList.add("dragging")
})
memEl.addEventListener("pointermove", (e) => {
  if (!swipe) return
  const dx = e.clientX - swipe.x
  swipe.card.style.transform = `translateX(${dx}px) rotate(${dx / 18}deg)`
  swipe.card.style.setProperty("--keep", Math.max(0, Math.min(1, dx / 110)))
  swipe.card.style.setProperty("--no", Math.max(0, Math.min(1, -dx / 110)))
})
memEl.addEventListener("pointerup", (e) => {
  if (!swipe) return
  const dx = e.clientX - swipe.x
  swipe.card.classList.remove("dragging")
  if (Math.abs(dx) > 110) decideFact(dx > 0)
  else { swipe.card.style.transform = ""; swipe.card.style.setProperty("--keep", 0); swipe.card.style.setProperty("--no", 0) }
  swipe = null
})

/* ------------------------------------------------------------------ story digest */

const digestArgs = () => ({ chapters: book.chapters, world: S.world, characters: S.characters, plot: S.plot, ledger: S.ledger })
const digestIsFresh = () => P.digestFresh(S.digest, digestArgs())

/**
 * Rewrites the digest when its sources changed. At most every five minutes unless asked, so a burst of
 * edits to notes produces one rewrite. Until it's current again, the writer reads everything in full.
 */
async function refreshDigest(force = false, now = false) {
  if (!book || (!hasKey && window.webkit)) return
  const source = P.digestSource(digestArgs())
  if (source.length < 400) return // too little to condense
  const h = P.hashText(source)
  if (S.digest?.hash === h && !now) return
  if (!now && !force && S.digest?.at && Date.now() - S.digest.at < 5 * 60e3) return
  S.learn.digestBusy = true
  if (!memEl.hidden) renderMemory()
  try {
    const pos = S.form?.target ? P.position(book.chapters, S.current, S.form) : null
    const text = (await generate(P.makeDigest({ source, position: pos }))).trim()
    if (text) {
      S.digest = { hash: h, text, at: Date.now() }
      call("saveDigest", { text: `<!-- Atelier story digest · ${new Date().toISOString()} · rewritten automatically when notes, characters, plot or chapters change -->\n\n${text}\n` }).catch(() => {})
    }
  } catch (e) { console.warn("digest:", e.message) }
  delete S.learn.digestBusy
}

// notes, characters and plot changing makes the digest stale: schedule a quiet refresh
const digestSoon = debounce(() => refreshDigest().then(saveState), 120000)
document.addEventListener("input", (e) => { if (e.target.closest("#world-list, #world-form, #deck, #sheet, #arc")) digestSoon() })
document.addEventListener("click", (e) => { if (e.target.closest("#world-list, #arc, #sheet, #memory .fact-actions")) digestSoon() })

/* ------------------------------------------------------------------ branch cards */

const brEl = $("branches")
const AXIS_LABEL = { reveal: "reveal", withhold: "withhold", "character-turn": "character turn", structure: "structure", "world-rule": "world rule", "reversal-of-reading": "reversal of reading" }

$("open-branches").onclick = () => toggleBranches()
document.addEventListener("keydown", (e) => {
  if (e.metaKey && e.shiftKey && e.key.toLowerCase() === "b") { e.preventDefault(); toggleBranches(true) }
  if (e.key === "Escape" && !brEl.hidden) toggleBranches(false)
})

function toggleBranches(show = brEl.hidden) {
  if (!book) return
  brEl.hidden = !show
  if (!show) return
  if (noKey()) return keyPanel(brEl, "Branches", "deal you branches")
  S.cards.offer = false
  renderBranchBadge()
  if (!(S.cards.deck ?? []).length && !S.cards.busy) dealBranches()
  else renderBranches()
  brEl.focus()
}

function renderBranchBadge() {
  const n = (S.cards?.deck ?? []).length
  const b = $("branch-badge")
  b.hidden = !n && !S.cards?.offer
  b.textContent = S.cards?.offer && !n ? "•" : n
}

async function dealBranches() {
  if (S.cards.busy) return
  S.cards.busy = true
  renderBranches()
  try {
    const history = [...(S.cards.offered ?? [])].slice(-24)
    const out = P.parseJSON(await generate(P.branchCards({ chapters: book.chapters, currentFile: S.current, world: S.world, characters: S.characters, form: S.form, plot: S.plot, ledger: S.ledger, learn: S.learn, digest: S.digest, history })))
    const cards = P.pickCards(out?.cards, S.world).map((c) => ({ ...c, id: uid(), at: Date.now(), file: S.current }))
    if (!cards.length) throw new Error("No usable branches this time (each must grow out of a note). Try again, or add a few notes.")
    S.cards.deck = [...(S.cards.deck ?? []), ...cards]
    S.cards.offered = [...(S.cards.offered ?? []), ...cards.map((c) => c.hook)].slice(-60)
    S.cards.keptWordsAtDeal = S.learn.keptWords ?? 0
  } catch (e) { showError(e) }
  delete S.cards.busy
  saveState(); renderBranchBadge()
  if (!brEl.hidden) renderBranches()
}

function noteName(ref) { const w = S.world.find((x) => x.id === ref); return w ? w.text.slice(0, 48) + (w.text.length > 48 ? "…" : "") : null }

function renderBranches() {
  const C = S.cards
  const deck = C.deck ?? []
  const top = deck[0]
  const draft = C.draft
  brEl.innerHTML = `
    <div class="br-head"><span class="idx">✦</span><span>Branches</span>
      <button class="chip" data-act="deal" ${C.busy ? "disabled" : ""}>${C.busy ? "Dealing…" : "Deal 3"}</button>
      <button class="x" data-act="close" aria-label="Close">×</button></div>
    ${draft ? `<div class="br-draft"><p>You passed on ${draft.because.length} ideas like this. Make it a rule?</p><p class="br-rule">${esc(draft.text)}</p><div class="panel-actions"><button class="chip" data-act="draft-no">Not a rule</button><button class="chip strong" data-act="draft-yes">Make it a rule</button></div></div>` : ""}
    <div class="br-stack" id="br-stack" tabindex="0" aria-label="Branch cards. Right arrow: steer toward it. Left: no. Up: later.">
      ${deck.slice(0, 3).reverse().map((c, k, arr) => `
        <article class="br-card ${c === top ? "first" : ""} ${C.flip === c.id ? "open" : ""}" data-id="${esc(c.id)}" style="--k:${arr.length - 1 - k}">
          <span class="br-axis">${esc(AXIS_LABEL[c.axis] ?? c.axis)}</span>
          <h3>${esc(c.hook)}</h3>
          <div class="br-more">
            <p><b>Move</b>${esc(c.move ?? "")}</p>
            <p><b>Opens / closes</b>${esc(c.consequence ?? "")}</p>
            <p><b>Costs your plan</b>${esc(c.cost ?? "none")}</p>
            <p><b>The reader now</b>${esc(c.reader_effect ?? "")}</p>
            <p class="br-touch">${(c.touches ?? []).map((t) => noteName(t.ref) ? `<span>${esc(t.effect ?? "")} · ${esc(noteName(t.ref))}</span>` : "").join("")}</p>
            ${c === top ? answerBox("card", c.id) : ""}
          </div>
          <span class="swipe-word keep">steer</span><span class="swipe-word no">no</span><span class="swipe-word later">later</span>
          <button class="br-flip" data-act="flip">${C.flip === c.id ? "less" : "what it costs ↓"}</button>
        </article>`).join("") || `<p class="hint-sm">${C.busy ? "Reading your notes and the latest pages…" : "No cards. Deal three: each grows out of your own clues, rules and characters, says what it costs your plan, and what the reader will suspect."}</p>`}
    </div>
    ${top ? `<div class="br-actions"><button class="chip" data-act="no">← No</button><button class="chip" data-act="later">↑ Later</button><button class="chip strong" data-act="steer">Steer →</button></div>` : ""}
    <div class="br-foot">
      ${(C.history ?? []).length ? `<button class="chip" data-act="undo">Undo</button>` : ""}
      <details ${C.showKeep ? "open" : ""}><summary>Kept for later · ${(C.keepers ?? []).length}</summary>
        ${(C.keepers ?? []).map((c) => `<div class="br-keeper" data-id="${esc(c.id)}"><span>${esc(c.hook)}</span><button class="chip" data-act="keeper-steer">Steer</button><button class="x" data-act="keeper-del" aria-label="Drop">×</button></div>`).join("") || `<p class="hint-sm">Nothing kept yet.</p>`}
      </details>
    </div>`
}

/** right: steer toward it · left: no · up: keep for later. Undo restores the card and reverses the effect. */
function decideBranch(kind) {
  const C = S.cards
  const c = C.deck?.[0]
  if (!c) return
  brEl.querySelector(`.br-card[data-id="${esc(c.id)}"]`)?.classList.add(`gone-${kind}`)
  C.deck.shift()
  const h = { kind, card: c }
  if (kind === "steer") {
    const note = { id: uid(), type: "toward", text: `${c.hook} ${c.move ?? ""}`.trim(), active: true, source: "card" }
    S.world.unshift(note)
    h.noteId = note.id
  } else if (kind === "no") {
    (C.rejections ??= []).push({ hook: c.hook, axis: c.axis, refs: (c.touches ?? []).map((t) => t.ref) })
    const d = P.avoidDraft(C.rejections, S.world)
    if (d && !(C.declined ?? []).includes(d.key)) C.draft = d
  } else (C.keepers ??= []).push(c)
  ;(C.history ??= []).push(h)
  C.history = C.history.slice(-10)
  saveState(); renderBranchBadge(); renderWorld()
  setTimeout(() => { renderBranches(); brEl.querySelector("#br-stack")?.focus() }, 260)
}

function undoBranch() {
  const C = S.cards
  const h = C.history?.pop()
  if (!h) return
  if (h.kind === "steer") S.world = S.world.filter((w) => w.id !== h.noteId)
  if (h.kind === "no") C.rejections?.pop()
  if (h.kind === "later") C.keepers = (C.keepers ?? []).filter((k) => k.id !== h.card.id)
  C.deck.unshift(h.card)
  saveState(); renderBranches(); renderBranchBadge(); renderWorld()
}

brEl.addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act
  const C = S.cards
  if (act === "close") toggleBranches(false)
  if (act === "deal") dealBranches()
  if (act === "steer" || act === "no" || act === "later") decideBranch(act)
  if (act === "undo") undoBranch()
  if (act === "flip") { const id = e.target.closest(".br-card").dataset.id; C.flip = C.flip === id ? null : id; renderBranches() }
  if (act === "draft-yes") { S.world.unshift({ id: uid(), type: "rule", text: C.draft.text, active: true, source: "branches" }); (C.declined ??= []).push(C.draft.key); C.rejections = []; C.draft = null; saveState(); renderWorld(); renderBranches() }
  if (act === "draft-no") { (C.declined ??= []).push(C.draft.key); C.draft = null; saveState(); renderBranches() }
  const keeper = e.target.closest(".br-keeper")
  if (act === "keeper-steer") { const c = C.keepers.find((k) => k.id === keeper.dataset.id); C.keepers = C.keepers.filter((k) => k !== c); C.deck.unshift(c); C.showKeep = true; decideBranch("steer") }
  if (act === "keeper-del") { C.keepers = C.keepers.filter((k) => k.id !== keeper.dataset.id); C.showKeep = true; saveState(); renderBranches() }
})
brEl.addEventListener("keydown", (e) => {
  if (!e.target.closest("#br-stack, .branches") || e.target.closest("textarea, input")) return
  if (e.key === "ArrowRight") { e.preventDefault(); decideBranch("steer") }
  if (e.key === "ArrowLeft") { e.preventDefault(); decideBranch("no") }
  if (e.key === "ArrowUp") { e.preventDefault(); decideBranch("later") }
})
let brDrag = null
brEl.addEventListener("pointerdown", (e) => {
  const card = e.target.closest(".br-card.first")
  if (!card || e.target.closest("button, textarea, form")) return
  brDrag = { card, x: e.clientX, y: e.clientY }
  card.setPointerCapture(e.pointerId)
  card.classList.add("dragging")
})
brEl.addEventListener("pointermove", (e) => {
  if (!brDrag) return
  const dx = e.clientX - brDrag.x, dy = Math.min(0, e.clientY - brDrag.y)
  brDrag.card.style.transform = `translate(${dx}px, ${dy}px) rotate(${dx / 22}deg)`
  brDrag.card.style.setProperty("--keep", Math.max(0, Math.min(1, dx / 110)))
  brDrag.card.style.setProperty("--no", Math.max(0, Math.min(1, -dx / 110)))
  brDrag.card.style.setProperty("--later", Math.max(0, Math.min(1, -dy / 90)))
})
brEl.addEventListener("pointerup", (e) => {
  if (!brDrag) return
  const dx = e.clientX - brDrag.x, dy = e.clientY - brDrag.y
  brDrag.card.classList.remove("dragging")
  if (dx > 110) decideBranch("steer")
  else if (dx < -110) decideBranch("no")
  else if (dy < -90) decideBranch("later")
  else { brDrag.card.style.transform = ""; ["--keep", "--no", "--later"].forEach((v) => brDrag.card.style.setProperty(v, 0)) }
  brDrag = null
})

/** A quiet offer, never a pop-up: after ~1,500 kept words, or when a chapter ends. */
function maybeOfferBranches() {
  const C = S.cards
  if ((C.deck ?? []).length || C.offer) return
  if ((S.learn.keptWords ?? 0) - (C.keptWordsAtDeal ?? 0) >= 1500) { C.offer = true; renderBranchBadge() }
}

/* ------------------------------------------------------------------ word stats */

const today = () => new Date().toLocaleDateString("sv-SE") // YYYY-MM-DD, local

/** Words added per day. The first time a chapter is seen it only sets the baseline, so old text isn't counted as today's. */
function trackWords(c) {
  const st = (S.stats ??= {})
  const counts = (st.counts ??= {})
  const n = P.countWords(c.text)
  if (counts[c.file] === undefined) { counts[c.file] = n; return }
  const delta = n - counts[c.file]
  counts[c.file] = n
  if (delta > 0) { const day = (st.days ??= {})[today()] ??= { w: 0, ai: 0 }; day.w += delta }
  saveState()
}

/* ------------------------------------------------------------------ welcome screen */

const welEl = $("welcome")

/** The black hole, large: starfield swirling in, the disc flowing, light bent over the top. */
function blackHole() {
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const stars = (n, rmin, rmax) => Array.from({ length: n }, () => {
    const a = rnd() * Math.PI * 2, r = rmin + rnd() * (rmax - rmin)
    return `<circle cx="${(Math.cos(a) * r).toFixed(1)}" cy="${(Math.sin(a) * r * 0.62).toFixed(1)}" r="${(0.4 + rnd() * 1.1).toFixed(2)}" opacity="${(0.25 + rnd() * 0.6).toFixed(2)}"/>`
  }).join("")
  const disc = (rx, ry, w, o, dash, dur) => `<ellipse rx="${rx}" ry="${ry}" stroke-width="${w}" opacity="${o}" stroke-dasharray="${dash}" style="animation-duration:${dur}s"/>`
  return `<svg class="bh" viewBox="-320 -210 640 420" aria-hidden="true">
    <defs>
      <radialGradient id="bh-glow"><stop offset="0" stop-color="#e8e5de" stop-opacity=".16"/><stop offset=".5" stop-color="#e8e5de" stop-opacity=".04"/><stop offset="1" stop-color="#e8e5de" stop-opacity="0"/></radialGradient>
      <clipPath id="bh-front"><rect x="-320" y="0" width="640" height="210"/></clipPath>
      <clipPath id="bh-back"><rect x="-320" y="-210" width="640" height="210"/></clipPath>
    </defs>
    <g class="bh-stars far">${stars(90, 140, 330)}</g>
    <g class="bh-stars near">${stars(40, 110, 260)}</g>
    <circle r="230" fill="url(#bh-glow)"/>
    <g class="bh-tilt" transform="rotate(-9)">
      <g class="bh-disc" clip-path="url(#bh-back)">${disc(270, 44, 0.8, 0.35, "2 9", 40)}${disc(225, 36, 1, 0.5, "40 14", 26)}${disc(185, 29, 1.4, 0.7, "70 10", 18)}${disc(150, 23, 2.2, 0.9, "120 6", 12)}</g>
      <g class="bh-lens">
        <path d="M -118 -6 C -112 -150, 112 -150, 118 -6" stroke-width="2.4" opacity=".85"/>
        <path d="M -142 -4 C -136 -178, 136 -178, 142 -4" stroke-width="1" opacity=".4"/>
        <path d="M -98 6 C -92 70, 92 70, 98 6" stroke-width="1.2" opacity=".35"/>
      </g>
      <circle r="84" class="bh-core"/>
      <circle r="87" class="bh-ring"/>
      <g class="bh-disc" clip-path="url(#bh-front)">${disc(270, 44, 0.8, 0.35, "2 9", 40)}${disc(225, 36, 1, 0.5, "40 14", 26)}${disc(185, 29, 1.6, 0.75, "70 10", 18)}${disc(150, 23, 3, 1, "120 6", 12)}</g>
    </g>
  </svg>`
}

const safeParse = (s) => { try { return s ? JSON.parse(s) : {} } catch { return {} } }

async function showWelcome() {
  welEl.hidden = false
  $("shelf").hidden = true
  const books = ((await call("shelf").catch(() => [])) ?? []).map((b) => ({ ...b, st: safeParse(b.state) }))
  renderWelcome(books)
}

function digestNow(text) {
  const m = String(text ?? "").match(/##\s*Now[^\n]*\n([\s\S]*?)(?:\n##|$)/i)
  const t = (m ? m[1] : "").replace(/\s+/g, " ").trim()
  return t.split(/(?<=[.!?])\s/).slice(0, 2).join(" ")
}

function renderWelcome(books) {
  const live = books.filter((b) => !b.missing)
  const first = live[0]
  const st = first?.st ?? {}
  // stats across every book on the shelf
  const days = {}
  for (const b of live) for (const [d, v] of Object.entries(b.st.stats?.days ?? {})) { days[d] ??= { w: 0, ai: 0 }; days[d].w += v.w ?? 0; days[d].ai += v.ai ?? 0 }
  const dayKey = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString("sv-SE") }
  const last14 = Array.from({ length: 14 }, (_, k) => days[dayKey(13 - k)]?.w ?? 0)
  const max14 = Math.max(1, ...last14)
  let streak = 0
  for (let k = days[dayKey(0)]?.w ? 0 : 1; days[dayKey(k)]?.w; k++) streak++
  const t = days[dayKey(0)] ?? { w: 0, ai: 0 }
  const yours = Math.max(0, t.w - t.ai)
  const total = live.reduce((n, b) => n + (b.words ?? 0), 0)
  // where the last book stands
  const target = P.targetWords(st.form)
  const pct = target ? (first.words / target) * 100 : null
  const beats = P.STRUCTURES[st.form?.structure]?.beats ?? []
  const nextBeat = pct !== null ? beats.find(([p]) => p > pct) : null
  const nextPlot = P.acceptedPlot(st.plot).find((p) => pct === null || p.at > pct)
  const lastPref = (st.learn?.prefs ?? []).at(-1)
  const now = digestNow(st.digest?.text)
  const ledgerLast = Object.values(st.ledger ?? {}).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0]
  const thoughts = [
    now && ["the story now", now],
    nextPlot && ["next on the arc", `${nextPlot.at}% · ${nextPlot.text}`],
    lastPref && ["learned from your edits", lastPref.text],
    st.learn?.profile && ["your taste", st.learn.profile.split("\n")[0]],
    st.learn?.audit?.items?.[0] && ["clue audit", st.learn.audit.items[0].note],
    ledgerLast && ["remembered", ledgerLast.summary],
  ].filter(Boolean)
  const waiting = [
    st.learn?.pending?.length && `${st.learn.pending.length} fact${st.learn.pending.length === 1 ? "" : "s"} to review`,
    st.cards?.deck?.length && `${st.cards.deck.length} branch${st.cards.deck.length === 1 ? "" : "es"} dealt`,
    st.cards?.keepers?.length && `${st.cards.keepers.length} kept for later`,
  ].filter(Boolean)
  const when = (ms) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
  welEl.innerHTML = `
    <div class="wel-drag"></div>
    <div class="wel-hole">${blackHole()}
      <div class="wel-mark"><h1 class="glitch" data-text="Atelier">Atelier</h1><p>co-writing desk · ${new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</p></div>
    </div>
    <div class="wel-side">
      ${first ? `<button class="wel-continue" data-path="${esc(first.path)}">
        <span class="wel-k">continue</span>
        <span class="wel-book">${esc(first.name)}</span>
        <span class="wel-where">${esc([(st.current ?? "").replace(/\.md$/, ""), pct !== null ? `${pct.toFixed(0)}% of ${target.toLocaleString("en-GB")} words` : `${first.words.toLocaleString("en-GB")} words`, nextBeat && `next: ${nextBeat[1].split(":")[0]}`].filter(Boolean).join(" · "))}</span>
        ${pct !== null ? `<span class="wel-bar"><i style="width:${Math.min(100, pct)}%"></i></span>` : ""}
        ${waiting.length ? `<span class="wel-wait">${waiting.join(" · ")}</span>` : ""}
      </button>` : `<div class="wel-continue empty"><span class="wel-k">begin</span><span class="wel-book">No books yet</span><span class="wel-where">Add a folder of chapters, or an empty folder for a new book.</span></div>`}

      <section class="wel-sec"><h3>Shelf</h3>
        <div class="wel-shelf">
          ${books.map((b, i) => `<button class="mini ${b.missing ? "missing" : ""} ${i === 0 ? "recent" : ""}" data-path="${esc(b.path)}" title="${esc(b.path)}">
            <span class="mini-name">${esc(b.name)}</span><span class="mini-meta">${b.missing ? `folder not found</span><span class="mini-fix"><span data-act="locate">Locate…</span><span data-act="remove">Remove</span>` : `${(b.words ?? 0).toLocaleString("en-GB")} w · ${when(b.modified)}`}</span>
            ${b.missing ? "" : `<span class="x" data-act="remove" aria-label="Remove ${esc(b.name)} from the shelf">×</span>`}</button>`).join("")}
          <button class="mini add" data-act="add"><span>＋</span><span class="mini-meta">add a book</span></button>
        </div>
      </section>

      <section class="wel-sec stats"><h3>Writing <small class="wel-goal">${esc(GOALS[prefs.goal] ?? "")}</small></h3>
        <div class="wel-stats">
          <div><b>${t.w.toLocaleString("en-GB")}</b><span>words today · goal ${X.dailyGoal(prefs, { target: target, writtenBeforeToday: (first?.words ?? 0) - t.w }).toLocaleString("en-GB")}</span><small>${t.w ? `${yours.toLocaleString("en-GB")} yours · ${t.ai.toLocaleString("en-GB")} kept from Atelier` : "nothing yet"}</small></div>
          <div><b>${streak}</b><span>day${streak === 1 ? "" : "s"} in a row</span></div>
          <div><b>${total.toLocaleString("en-GB")}</b><span>words on the shelf</span></div>
        </div>
        <span class="wel-k wel-bars-k">last 14 days</span><div class="wel-bars" aria-label="Words per day, last 14 days">${last14.map((w, k) => `<i style="height:${Math.max(2, (w / max14) * 100)}%" title="${dayKey(13 - k)}: ${w} words"></i>`).join("")}</div>
      </section>

      <section class="wel-sec"><h3>Atelier has been thinking</h3>
        ${thoughts.map(([k, v]) => `<div class="thought"><span>${esc(k)}</span><p>${esc(String(v).slice(0, 220))}${String(v).length > 220 ? "…" : ""}</p></div>`).join("") || `<p class="hint-sm">Nothing yet. Write, keep a line or two, rewrite them your way: Atelier learns from that, remembers your chapters and keeps a digest of the book.</p>`}
      </section>
    </div>`
}

welEl.addEventListener("click", async (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act
  const mini = e.target.closest("[data-path]")
  if (act === "remove" && mini) { e.stopPropagation(); await call("removeFromShelf", { path: mini.dataset.path }); return showWelcome() }
  if (act === "add") { if (await openBook("openBook")) welEl.hidden = true; return }
  if (act === "locate" && mini) { if (await locateBook(mini.dataset.path)) welEl.hidden = true; else showWelcome(); return }
  if (mini && !mini.classList.contains("missing")) {
    const opened = book?.path === mini.dataset.path || await openBook("loadBook", { path: mini.dataset.path })
    if (opened) welEl.hidden = true
  }
})
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !welEl.hidden && book) welEl.hidden = true })
welEl.addEventListener("pointermove", (e) => {
  // a slight parallax: the far stars drift less than the near ones
  const x = (e.clientX / innerWidth - 0.5), y = (e.clientY / innerHeight - 0.5)
  welEl.style.setProperty("--px", x.toFixed(3))
  welEl.style.setProperty("--py", y.toFixed(3))
})

/* ------------------------------------------------------------------ start */

showWelcome() // the welcome screen comes first; the book opens from there

/* ------------------------------------------------------------------ answering an item (facts, cards, suggestions) */

/** A small "answer it" box. The author's words become canon; the AI rewrites the item to match. */
function answerBox(kind, id) {
  return `<form class="answer" data-kind="${kind}" data-id="${id}"><textarea rows="2" placeholder="Answer or correct it in your own words: “No, she was alive during the Flood but never attacked by it…”"></textarea><button class="chip" type="submit">Rewrite</button></form>`
}

async function reviseItem(kind, item, answer) {
  const out = P.parseJSON(await generate(P.revise({ kind, item, answer, world: S.world, characters: S.characters, digest: S.digest, chapters: book.chapters, plot: S.plot, ledger: S.ledger })))
  if (!out) throw new Error("Couldn't rewrite it this time. Try again, or edit it by hand.")
  return out
}

document.addEventListener("submit", async (e) => {
  const form = e.target.closest("form.answer")
  if (!form) return
  e.preventDefault()
  const answer = form.querySelector("textarea").value.trim()
  if (!answer) return
  const { kind, id } = form.dataset
  const btn = form.querySelector("button")
  btn.disabled = true
  btn.textContent = "Rewriting…"
  try {
    if (kind === "fact") {
      const f = S.learn.pending.find((x) => x.id === id)
      const out = await reviseItem("fact", { text: f.text }, answer)
      if (out.drop) S.learn.pending = S.learn.pending.filter((x) => x !== f)
      else Object.assign(f, { text: out.text ?? f.text, answered: answer })
      renderMemory(); renderMemoryBadge()
    }
    if (kind === "card") {
      const c = S.cards.deck.find((x) => x.id === id)
      const out = await reviseItem("card", { hook: c.hook, move: c.move, consequence: c.consequence, cost: c.cost, reader_effect: c.reader_effect }, answer)
      if (out.drop) S.cards.deck = S.cards.deck.filter((x) => x !== c)
      else for (const k of ["hook", "move", "consequence", "cost", "reader_effect"]) if (typeof out[k] === "string" && out[k].trim()) c[k] = out[k]
      renderBranches(); renderBranchBadge()
    }
    if (kind === "suggestion") {
      const s = S.edits.list.find((x) => x.id === id)
      const out = await reviseItem("suggestion", { kind: s.kind, quote: s.quote, replacement: s.replacement, reason: s.reason }, answer)
      if (out.drop) S.edits.list = S.edits.list.filter((x) => x !== s)
      else Object.assign(s, { kind: out.kind === "fix" || out.kind === "note" ? out.kind : s.kind, replacement: out.replacement ?? s.replacement, reason: out.reason ?? s.reason })
      renderReview(); renderReviewBadge()
    }
    saveState()
  } catch (err) { showError(err); btn.disabled = false; btn.textContent = "Rewrite" }
})

/* ------------------------------------------------------------------ suggested edits */

const revEl = $("review")
const CAT_LABEL = { continuity: "continuity", clarity: "clarity", line: "line", pacing: "pacing", tension: "tension", voice: "voice" }

$("open-review").onclick = () => toggleReview()
document.addEventListener("keydown", (e) => {
  if (e.metaKey && e.shiftKey && e.key.toLowerCase() === "e") { e.preventDefault(); toggleReview(true) }
  if (e.key === "Escape" && !revEl.hidden) toggleReview(false)
})

function toggleReview(show = revEl.hidden) {
  if (!book) return
  const sel = getSelection()
  const picked = sel && !sel.isCollapsed && pageEl.contains(sel.anchorNode) ? sel.toString() : ""
  revEl.hidden = !show
  if (!show) { CSS.highlights?.delete("sugg"); CSS.highlights?.delete("sugg-focus"); return }
  $("branches").hidden = true
  if (noKey()) return keyPanel(revEl, "Review", "read your pages")
  const mine = (S.edits.list ?? []).filter((s) => s.file === S.current)
  if (picked.trim().length > 40 || !mine.length) runReview(picked.trim().length > 40 ? picked : null)
  else { renderReview(); paintHighlights() }
}

function renderReviewBadge() {
  const n = (S.edits?.list ?? []).filter((s) => s.file === S.current).length
  const b = $("review-badge")
  b.hidden = !n
  b.textContent = n
}

async function runReview(selection) {
  const c = chapter()
  if (!c || S.edits.busy) return
  S.edits.busy = true
  S.edits.scope = selection ? "the selected passage" : "the end of this chapter"
  renderReview()
  try {
    const passage = selection ?? c.text.slice(-12000)
    const out = P.parseJSON(await generate(P.reviewEdits({ passage, chapters: book.chapters, currentFile: S.current, world: S.world, characters: S.characters, form: S.form, plot: S.plot, ledger: S.ledger, learn: S.learn, digest: S.digest, muted: S.edits.muted ?? [], rejected: S.edits.rejected ?? [] })))
    const fresh = (out?.suggestions ?? [])
      .filter((s) => s.quote && P.EDIT_KINDS.includes(s.category) && !(S.edits.muted ?? []).includes(s.category) && P.locate(c.text, s.quote) >= 0)
      .slice(0, 5)
      .map((s) => ({ id: uid(), kind: s.kind === "fix" && s.replacement ? "fix" : "note", category: s.category, quote: s.quote, replacement: s.replacement ?? "", reason: s.reason ?? "", file: S.current }))
    // continuity first, then as the editor ranked them
    fresh.sort((a, b) => (a.category === "continuity" ? 0 : 1) - (b.category === "continuity" ? 0 : 1))
    S.edits.list = [...(S.edits.list ?? []).filter((s) => s.file !== S.current), ...fresh]
    S.edits.at = Date.now()
  } catch (e) { showError(e) }
  delete S.edits.busy
  saveState(); renderReviewBadge()
  if (!revEl.hidden) { renderReview(); paintHighlights() }
}

function renderReview() {
  const E = S.edits
  const list = (E.list ?? []).filter((s) => s.file === S.current)
  revEl.innerHTML = `
    <div class="br-head"><span class="idx">✎</span><span>Review</span>
      <button class="chip" data-act="rerun" ${E.busy ? "disabled" : ""}>${E.busy ? "Reading…" : "Review again"}</button>
      <button class="x" data-act="close" aria-label="Close">×</button></div>
    <p class="rv-scope">${E.busy ? `Reading ${esc(E.scope ?? "")} against your notes, characters and pacing…` : list.length ? `${list.length} suggestion${list.length === 1 ? "" : "s"} on ${esc(E.scope ?? "this chapter")}. Your voice is the reference: fragments and odd rhythm are left alone.` : "Nothing to change. Select a passage and press Review to look at just that."}</p>
    <div class="rv-list">
      ${list.map((s) => `
        <article class="rv ${esc(s.kind)}" data-id="${esc(s.id)}">
          <div class="rv-top"><span class="rv-cat">${esc(CAT_LABEL[s.category] ?? s.category)}</span><span class="rv-kind">${s.kind === "fix" ? "fix" : "note"}</span></div>
          ${s.kind === "fix"
            ? `<p class="rv-diff"><del>${esc(s.quote)}</del> <ins>${esc(s.replacement)}</ins></p>`
            : `<p class="rv-quote">“${esc(s.quote)}”</p>`}
          <p class="rv-reason">${esc(s.reason)}</p>
          <div class="rv-actions">
            ${s.kind === "fix" ? `<button class="chip strong" data-act="apply">✓ Apply</button>` : `<button class="chip" data-act="version" ${s.busy ? "disabled" : ""}>${s.busy ? "Writing…" : "Show me a version"}</button>`}
            <button class="chip" data-act="reject">✗</button>
            <button class="chip" data-act="mute" title="Stop flagging ${esc(s.category)} in this book">Don't flag ${esc(s.category)}</button>
          </div>
          <details><summary>Answer</summary>${answerBox("suggestion", s.id)}</details>
        </article>`).join("")}
    </div>
    ${(E.muted ?? []).length ? `<p class="rv-muted">Not flagging: ${E.muted.map((m) => `<button class="chip" data-unmute="${m}">${esc(m)} ×</button>`).join(" ")}</p>` : ""}`
}

/** Highlights each suggestion's span in the page without touching the text (CSS Custom Highlight API). */
function paintHighlights(focusId) {
  if (!window.Highlight || !CSS.highlights) return
  const all = [], focus = []
  for (const s of (S.edits.list ?? []).filter((x) => x.file === S.current)) {
    const r = rangeOf(s.quote)
    if (r) { all.push(r); if (s.id === focusId) focus.push(r) }
  }
  CSS.highlights.set("sugg", new Highlight(...all))
  CSS.highlights.set("sugg-focus", new Highlight(...focus))
  focus[0]?.startContainer.parentElement?.scrollIntoView({ block: "center", behavior: "smooth" })
}

/** A DOM range covering `quote` inside one block of the page, or null. */
function rangeOf(quote) {
  for (const el of pageEl.querySelectorAll(".block")) {
    const at = P.locate(el.textContent, quote)
    if (at < 0) continue
    const r = document.createRange()
    let pos = 0, started = false
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const len = n.data.length
      if (!started && at < pos + len) { r.setStart(n, at - pos); started = true }
      if (started && at + quote.length <= pos + len) { r.setEnd(n, at + quote.length - pos); return r }
      pos += len
    }
  }
  return null
}

function applyEdit(s) {
  const c = chapter()
  const at = P.locate(c.text, s.quote)
  if (at < 0) throw new Error("That passage has changed since the review, so the fix can't be placed. Review again.")
  c.text = c.text.slice(0, at) + s.replacement + c.text.slice(at + s.quote.length)
  $("save-state").textContent = "…"
  saveChapter()
  renderText()
}

revEl.addEventListener("click", async (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act
  const E = S.edits
  if (act === "close") return toggleReview(false)
  if (act === "rerun") return runReview(null)
  const un = e.target.closest("[data-unmute]")?.dataset.unmute
  if (un) { E.muted = E.muted.filter((m) => m !== un); saveState(); return renderReview() }
  const card = e.target.closest(".rv")
  if (!card) return
  const s = E.list.find((x) => x.id === card.dataset.id)
  if (!act) return paintHighlights(s.id) // clicking a suggestion shows it in the text
  try {
    if (act === "apply") { applyEdit(s); E.list = E.list.filter((x) => x !== s) }
    if (act === "reject") { (E.rejected ??= []).push(s.quote.slice(0, 120)); E.list = E.list.filter((x) => x !== s) }
    if (act === "mute") { (E.muted ??= []).push(s.category); E.list = E.list.filter((x) => x.category !== s.category) }
    if (act === "version") {
      s.busy = true; renderReview()
      const passage = chapter().text.slice(-12000)
      const v = (await generate(P.showVersion({ suggestion: s, passage }))).trim().replace(/^["“]|["”]$/g, "")
      delete s.busy
      if (v) Object.assign(s, { kind: "fix", replacement: v })
    }
  } catch (err) { delete s.busy; showError(err) }
  saveState(); renderReviewBadge(); renderReview(); paintHighlights()
})

/* ================================================================== the desk: prefs, AI mode, advice, counter,
   settings, onboarding, inspiration paper, mind map, timer */

/* ------------------------------------------------------------------ prefs */

const savePrefs = debounce(() => call("savePrefs", { json: JSON.stringify(prefs) }).catch(showError), 300)

function applyPrefs() {
  const r = document.documentElement.style
  r.setProperty("--page-size", `${prefs.fontSize}px`)
  r.setProperty("--page-width", `${prefs.pageWidth}ch`)
  r.setProperty("--page-lh", String(prefs.lineHeight))
  pageEl.querySelectorAll(".block[contenteditable]").forEach((b) => b.setAttribute("spellcheck", String(prefs.spellcheck)))
  $("wc").hidden = !prefs.showCounter
  renderAiButton()
  renderCounter()
}

const getPref = (path) => path.split(".").reduce((o, k) => o?.[k], prefs)
function setPref(path, value) {
  const keys = path.split(".")
  const last = keys.pop()
  keys.reduce((o, k) => o[k], prefs)[last] = value
  savePrefs()
  applyPrefs()
}

/* ------------------------------------------------------------------ AI mode: live, advice only, off */

const AI_LABEL = { live: "AI · live", advice: "AI · advice", off: "AI · off" }
function renderAiButton() {
  const b = $("live")
  const needs = noKey() && aiMode() !== "off"
  b.classList.toggle("nokey", needs)
  b.textContent = needs ? "AI · needs key" : AI_LABEL[aiMode()]
  b.setAttribute("aria-pressed", String(aiMode() !== "off"))
  b.title = { live: "Suggests the next line in grey as you write. Tab takes a sentence, ⌥→ a word, Esc dismisses. Click to switch to advice only.", advice: "Advice only: short notes beside the page, never words in your text. Click to turn the AI off.", off: "The AI stays quiet while you write. Click for live suggestions." }[aiMode()]
  if (needs) b.title = "Atelier needs a Claude key to write with you. Click to open Settings."
  $("regen").hidden = aiMode() !== "live"
  $("take").hidden = aiMode() !== "live"
  $("advice").hidden = aiMode() !== "advice" || !S.advice?.length
}

function setAiMode(m) {
  prefs.ai = m
  savePrefs()
  if (m !== "live") { dropFollow(); if (mode === "take") { resetTakes(); mode = "follow" } }
  renderAiButton()
  renderGhost()
  if (m === "live") { focusEnd(); scheduleFollow() }
}

/* ------------------------------------------------------------------ advice */

let adviceTimer = null
let adviceRun = null

function scheduleAdvice(inputType = "") {
  clearTimeout(adviceTimer)
  if (aiMode() !== "advice" || inputType.startsWith("delete") || !caretAtEnd()) return
  const text = endText(chapter())
  if (!/[.!?…]["”’)]?\s*$/.test(text) && !/\n\s*$/.test(text)) return
  const since = P.countWords(text) - (S.adviceAt?.[S.current] ?? 0)
  if (since < (prefs.adviceEvery === "sentence" ? 12 : 60)) return
  adviceTimer = setTimeout(requestAdvice, 2500) // only once they pause
}

async function requestAdvice() {
  const c = chapter()
  if (!c || aiMode() !== "advice" || adviceRun || (!hasKey && window.webkit)) return
  S.advice ??= []
  const previous = S.advice.slice(0, 6).map((a) => a.text)
  const req = P.advice({ chapters: book.chapters, currentFile: S.current, world: S.world, characters: S.characters, form: S.form, plot: S.plot, ledger: S.ledger, learn: S.learn, digest: S.digest, previous })
  const item = { id: uid(), text: "", at: Date.now(), file: S.current }
  S.advice.unshift(item)
  S.advice = S.advice.slice(0, 20)
  adviceIdx = 0
  adviceRun = generate(req, (_, full) => { item.text = full.trim(); renderAdvice() })
  renderAdvice()
  try { item.text = (await adviceRun).trim() } catch (e) { S.advice = S.advice.filter((a) => a !== item); showError(e) }
  adviceRun = null
  ;(S.adviceAt ??= {})[S.current] = P.countWords(endText(c))
  renderAdvice(); saveState()
}

let adviceIdx = 0
function renderAdvice() {
  const list = S.advice ?? []
  const el = $("advice")
  el.hidden = aiMode() !== "advice" || !list.length
  if (el.hidden) return
  adviceIdx = Math.min(adviceIdx, list.length - 1)
  const a = list[adviceIdx]
  el.innerHTML = `<span class="adv-k">advice</span>
    <p>${esc(a.text || "…")}${adviceRun && adviceIdx === 0 ? '<span class="cursor"></span>' : ""}</p>
    <span class="adv-nav"><button data-act="newer" ${adviceIdx === 0 ? "disabled" : ""} aria-label="Newer advice">‹</button><span>${adviceIdx + 1}/${list.length}</span><button data-act="older" ${adviceIdx >= list.length - 1 ? "disabled" : ""} aria-label="Older advice">›</button></span>
    <button class="chip" data-act="more" title="Ask for advice now">Ask</button>
    <button class="x" data-act="dismiss" aria-label="Dismiss this advice">×</button>`
}
$("advice").addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act
  if (act === "newer") adviceIdx--
  if (act === "older") adviceIdx++
  if (act === "dismiss") { S.advice.splice(adviceIdx, 1); saveState() }
  if (act === "more") return requestAdvice()
  renderAdvice()
})

/* ------------------------------------------------------------------ word counter */

function todayWords() {
  const st = S.stats ?? {}
  const c = chapter()
  const logged = st.days?.[today()]?.w ?? 0
  const pending = c && st.counts?.[c.file] !== undefined ? Math.max(0, P.countWords(c.text) - st.counts[c.file]) : 0
  return logged + pending
}

function goalToday() {
  if (!book) return prefs.dailyWords
  const bookWords = book.chapters.reduce((n, c) => n + P.countWords(c.text), 0)
  return X.dailyGoal(prefs, { target: P.targetWords(S.form), writtenBeforeToday: bookWords - todayWords() })
}

let selWords = 0
const renderCounter = debounce(() => {
  const el = $("wc")
  if (!el) return
  const c = chapter()
  if (!book || !c) { el.innerHTML = ""; return }
  const ch = P.countWords(c.text)
  const all = book.chapters.reduce((n, x) => n + P.countWords(x.text), 0)
  const t = todayWords(), g = goalToday()
  const pct = g ? Math.min(100, (t / g) * 100) : 0
  el.innerHTML = `${selWords ? `<b>${selWords.toLocaleString("en-GB")}</b> selected · ` : ""}<b>${ch.toLocaleString("en-GB")}</b> chapter · ${all.toLocaleString("en-GB")} book · <span class="wc-today ${t >= g ? "met" : ""}" title="Today's goal${prefs.dailyMode === "deadline" ? ", from your deadline" : ""}">${t.toLocaleString("en-GB")} / ${g.toLocaleString("en-GB")} today<i style="width:${pct}%"></i></span>`
  if (g && t >= g && S.stats?.goalHit !== today()) { (S.stats ??= {}).goalHit = today(); saveState(); toast(`Today's goal: ${g.toLocaleString("en-GB")} words. Done.`) }
}, 250)

document.addEventListener("selectionchange", () => {
  const sel = getSelection()
  const n = sel && !sel.isCollapsed && pageEl.contains(sel.anchorNode) ? P.countWords(sel.toString()) : 0
  if (n !== selWords) { selWords = n; renderCounter() }
})

/** A short note at the foot of the page. `action` = [label, fn] adds one button, e.g. Undo. */
function toast(text, action) {
  const n = $("notice")
  n.hidden = false
  n.classList.add("ok")
  n.innerHTML = `<span>${esc(text)}</span>${action ? `<button class="chip" data-act="do">${esc(action[0])}</button>` : ""}<button aria-label="Dismiss">×</button>`
  const close = () => { n.hidden = true; n.classList.remove("ok") }
  n.querySelector("button:last-child").onclick = close
  if (action) n.querySelector("[data-act=do]").onclick = () => { close(); action[1]() }
  setTimeout(() => { if (n.classList.contains("ok")) close() }, 6000)
}

/* typewriter mode: the line being written stays in the middle of the page */
pageEl.addEventListener("input", () => {
  if (!prefs.typewriter) return
  const sel = getSelection()
  if (!sel?.rangeCount) return
  const r = sel.getRangeAt(0).getBoundingClientRect()
  const wrap = $("page-wrap"), w = wrap.getBoundingClientRect()
  if (r.height) wrap.scrollTop += r.top - (w.top + wrap.clientHeight / 2)
})

/* ------------------------------------------------------------------ settings */

const setEl = $("settings")
const DAYS = [["Mon", 1], ["Tue", 2], ["Wed", 3], ["Thu", 4], ["Fri", 5], ["Sat", 6], ["Sun", 0]]
const GOALS = { finish: "Finish a book", habit: "Write every day", explore: "Explore an idea" }

function openSettings(section) {
  setEl.hidden = false
  renderSettings()
  if (section) setEl.querySelector(`#set-${section}`)?.scrollIntoView({ block: "start" })
}
window.atelierOpenSettings = () => openSettings()

function renderSettings() {
  const sel = (path, opts) => `<select data-pref="${path}">${Object.entries(opts).map(([v, l]) => `<option value="${v}" ${String(getPref(path)) === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`
  const num = (path, min, max, step = 1, unit = "") => `<span class="set-num"><input type="number" data-pref="${path}" data-num min="${min}" max="${max}" step="${step}" value="${getPref(path)}">${unit ? `<small>${unit}</small>` : ""}</span>`
  const range = (path, min, max, step, show) => `<span class="set-range"><input type="range" data-pref="${path}" data-num min="${min}" max="${max}" step="${step}" value="${getPref(path)}"><small>${show(getPref(path))}</small></span>`
  const tick = (path) => `<input type="checkbox" class="set-tick" data-pref="${path}" data-bool ${getPref(path) ? "checked" : ""}>`
  const row = (label, ctl, hint = "") => `<label class="set-row"><span class="set-l">${label}${hint ? `<small>${hint}</small>` : ""}</span>${ctl}</label>`
  const g = goalToday()
  setEl.innerHTML = `
    <div class="sheet-head">
      <div><span class="sheet-kicker">Atelier · every book</span><h2 class="arc-title">Settings</h2></div>
      <div class="sheet-tools"><button class="chip" data-act="onboard">Run setup again</button><button class="chip strong" data-act="close">Done</button></div>
    </div>
    <div class="set-grid">
      <section class="ss" id="set-goals"><h3>Goals</h3>
        ${row("Writing toward", sel("goal", GOALS))}
        ${row("Daily target", sel("dailyMode", { fixed: "A fixed number of words", deadline: "Worked out from a deadline" }))}
        ${prefs.dailyMode === "fixed" ? row("Words per day", num("dailyWords", 50, 20000, 50))
          : row("Finish by", `<input type="date" data-pref="deadline" value="${esc(prefs.deadline)}">`)
            + row("Book length", num("totalWords", 1000, 1000000, 1000, "words"), "used when the open book has no length set")
            + `<div class="set-row days"><span class="set-l">Writing days</span><span class="set-days">${DAYS.map(([n, d]) => `<button data-day="${d}" class="${prefs.writingDays.includes(d) ? "on" : ""}">${n}</button>`).join("")}</span></div>`}
        <p class="hint-sm">Today's goal: <b>${g.toLocaleString("en-GB")} words</b>${prefs.dailyMode === "deadline" && prefs.deadline ? `, ${X.daysLeft(prefs.deadline, prefs.writingDays)} writing days left. A missed day spreads over the rest.` : "."}</p>
        ${row("Word counter", tick("showCounter"), "under the chapter tabs")}
      </section>
      <section class="ss" id="set-ai"><h3>AI</h3>
        <div class="set-modes">${[["live", "Live", "The next line in grey as you write. Keep it word by word, or type over it."], ["advice", "Advice only", "Short notes beside the page. It never puts words in your text."], ["off", "Off", "Just you and the page."]].map(([v, n, d]) => `<button data-ai="${v}" class="${aiMode() === v ? "on" : ""}"><b>${n}</b><small>${d}</small></button>`).join("")}</div>
        ${row("Wait before suggesting", range("followDelay", 200, 1500, 50, (v) => `${(v / 1000).toFixed(2)} s`), "mid-sentence; after a full stop it's instant")}
        ${row("Advice comes", sel("adviceEvery", { sentence: "After most sentences", paragraph: "After a paragraph or so" }))}
        ${row("Claude key & models", `<button class="chip" data-act="key">${hasKey ? "Change…" : "Add key…"}</button>`, "kept in your Keychain")}
      </section>
      <section class="ss" id="set-editor"><h3>Page</h3>
        ${row("Text size", range("fontSize", 13, 26, 1, (v) => `${v} px`))}
        ${row("Line width", range("pageWidth", 45, 95, 1, (v) => `${v} ch`))}
        ${row("Line spacing", range("lineHeight", 1.3, 2.2, 0.02, (v) => Number(v).toFixed(2)))}
        ${row("Typewriter mode", tick("typewriter"), "the line you write stays mid-page")}
        ${row("Spellcheck", tick("spellcheck"))}
      </section>
      <section class="ss" id="set-timer"><h3>Timer</h3>
        ${row("Focus", num("pomo.work", 1, 180, 1, "min"))}
        ${row("Short break", num("pomo.short", 1, 60, 1, "min"))}
        ${row("Long break", num("pomo.long", 1, 90, 1, "min"))}
        ${row("Long break after", num("pomo.every", 1, 12, 1, "focus blocks"))}
        ${row("Start the next one by itself", tick("pomo.autoStart"))}
        ${row("Sound", tick("pomo.sound"))}
        ${row("Volume", range("pomo.volume", 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`) + ` <button class="chip" data-act="chime">Test</button>`)}
      </section>
    </div>`
}

setEl.addEventListener("input", (e) => {
  const path = e.target.dataset.pref
  if (!path || e.target.type === "number") return
  const v = e.target.dataset.bool !== undefined ? e.target.checked : e.target.dataset.num !== undefined ? Number(e.target.value) : e.target.value
  setPref(path, v)
  const out = e.target.nextElementSibling
  if (e.target.type === "range" && out) out.textContent = { followDelay: `${(v / 1000).toFixed(2)} s`, fontSize: `${v} px`, pageWidth: `${v} ch`, lineHeight: v.toFixed(2), "pomo.volume": `${Math.round(v * 100)}%` }[path]
  if (e.target.tagName === "SELECT" || path === "deadline") renderSettings()
})
setEl.addEventListener("change", (e) => {
  const path = e.target.dataset.pref
  if (!path || e.target.type !== "number") return
  const v = Math.min(Number(e.target.max), Math.max(Number(e.target.min), Number(e.target.value) || getPref(path)))
  setPref(path, v)
  renderSettings()
  if (path.startsWith("pomo.")) resetTimer()
})
setEl.addEventListener("click", (e) => {
  const t = e.target.closest("button")
  if (!t) return
  if (t.dataset.ai) { setAiMode(t.dataset.ai); renderSettings() }
  if (t.dataset.day) {
    const d = Number(t.dataset.day)
    prefs.writingDays = prefs.writingDays.includes(d) ? prefs.writingDays.filter((x) => x !== d) : [...prefs.writingDays, d]
    if (!prefs.writingDays.length) prefs.writingDays = [d] // at least one day counts
    savePrefs(); renderSettings(); renderCounter()
  }
  const act = t.dataset.act
  if (act === "close") setEl.hidden = true
  if (act === "key") call("openSettings")
  if (act === "chime") chime(true)
  if (act === "onboard") { setEl.hidden = true; startOnboarding() }
})
document.addEventListener("keydown", (e) => {
  if (e.metaKey && e.key === ",") { e.preventDefault(); openSettings() }
  if (e.key === "Escape" && !setEl.hidden) setEl.hidden = true
})

/* ------------------------------------------------------------------ onboarding */

const obEl = $("onboard")
let ob = null // { step, p }

const OB_STEPS = [
  {
    q: "What are you writing toward?",
    sub: "It sets what the counter and the welcome screen keep in front of you. Change it any time in Settings.",
    body: (p) => `<div class="ob-opts">${Object.entries({ finish: "A finished book, with a length and maybe a date", habit: "A daily habit: show up, write, stop", explore: "Finding out what this story is" }).map(([v, d]) => `<button data-set="goal" data-v="${v}" class="${p.goal === v ? "on" : ""}"><b>${GOALS[v]}</b><small>${d}</small></button>`).join("")}</div>`,
  },
  {
    q: "How much a day?",
    sub: "A fixed number, or one worked out from a deadline that recalculates every day, so a missed day spreads over the rest.",
    body: (p) => `<div class="ob-seg"><button data-set="dailyMode" data-v="fixed" class="${p.dailyMode === "fixed" ? "on" : ""}">Words per day</button><button data-set="dailyMode" data-v="deadline" class="${p.dailyMode === "deadline" ? "on" : ""}">I have a deadline</button></div>
      ${p.dailyMode === "fixed"
        ? `<div class="ob-opts row">${[250, 500, 1000, 1667].map((n) => `<button data-set="dailyWords" data-v="${n}" data-num class="${p.dailyWords === n ? "on" : ""}"><b>${n.toLocaleString("en-GB")}</b><small>${{ 250: "a page", 500: "steady", 1000: "ambitious", 1667: "NaNoWriMo pace" }[n]}</small></button>`).join("")}</div>
           <label class="ob-field">or exactly <input type="number" min="50" step="50" data-field="dailyWords" value="${p.dailyWords}"> words</label>`
        : `<label class="ob-field">Finish by <input type="date" data-field="deadline" value="${esc(p.deadline)}"></label>
           <label class="ob-field">Book length <input type="number" min="1000" step="1000" data-field="totalWords" value="${p.totalWords}"> words</label>
           <p class="ob-calc">${p.deadline ? `≈ <b>${X.dailyGoal(p, { target: p.totalWords, writtenBeforeToday: 0 }).toLocaleString("en-GB")}</b> words a day over ${X.daysLeft(p.deadline, p.writingDays)} days` : "Pick a date to see the daily number."}</p>`}`,
  },
  {
    q: "How should the AI work with you?",
    sub: "You can switch while writing with the AI button under the page.",
    body: (p) => `<div class="ob-opts">${[["live", "Live", "It suggests the next line in grey as you write. Tab keeps a sentence, ⌥→ a word, or just keep typing. If you type a wrong word and delete it, the suggestion comes back."], ["advice", "Advice only", "A short note beside the page now and then, about what you just wrote. It never puts words in your text."], ["off", "Off", "Just you and the page. The rest of Atelier (cast, world, arc, memory) still works when you ask."]].map(([v, n, d]) => `<button data-set="ai" data-v="${v}" class="${p.ai === v ? "on" : ""}"><b>${n}</b><small>${d}</small></button>`).join("")}</div>`,
  },
  {
    q: "A timer?",
    sub: "A pomodoro: focus, a short break, and a longer one after every four. It lives in the header; you start it when you want.",
    body: (p) => `<div class="ob-opts row">${[[25, 5, "classic"], [45, 10, "long focus"], [50, 10, "deep work"]].map(([w, s, d]) => `<button data-pomo="${w},${s}" class="${p.pomo.work === w && p.pomo.short === s ? "on" : ""}"><b>${w} / ${s}</b><small>${d}</small></button>`).join("")}</div>
      <label class="ob-field"><input type="checkbox" data-sound ${p.pomo.sound ? "checked" : ""}> a soft chime when a block ends</label>`,
  },
]

function startOnboarding() {
  ob = { step: 0, p: structuredClone(prefs) }
  obEl.hidden = false
  renderOnboarding()
}

function renderOnboarding() {
  const s = OB_STEPS[ob.step]
  obEl.innerHTML = `<div class="ob-card">
    <div class="ob-top"><span class="sheet-kicker">Setup · ${ob.step + 1} of ${OB_STEPS.length}</span><button class="ob-skip" data-act="skip">Skip setup</button></div>
    <div class="ob-dots">${OB_STEPS.map((_, i) => `<i class="${i <= ob.step ? "on" : ""}"></i>`).join("")}</div>
    <h2>${s.q}</h2><p class="ob-sub">${s.sub}</p>
    ${s.body(ob.p)}
    <div class="ob-actions">${ob.step ? `<button class="chip" data-act="back">Back</button>` : "<span></span>"}<button class="chip strong" data-act="next">${ob.step === OB_STEPS.length - 1 ? "Start writing" : "Next"}</button></div>
  </div>`
}

function finishOnboarding(save) {
  if (save) prefs = X.mergePrefs({ ...ob.p, onboarded: true })
  else prefs.onboarded = true
  ob = null
  obEl.hidden = true
  call("savePrefs", { json: JSON.stringify(prefs) }).catch(showError)
  applyPrefs(); resetTimer()
}

obEl.addEventListener("click", (e) => {
  const t = e.target.closest("button")
  if (!t || !ob) return
  if (t.dataset.set) { ob.p[t.dataset.set] = t.dataset.num !== undefined ? Number(t.dataset.v) : t.dataset.v; renderOnboarding() }
  if (t.dataset.pomo) { const [w, s] = t.dataset.pomo.split(",").map(Number); Object.assign(ob.p.pomo, { work: w, short: s }); renderOnboarding() }
  const act = t.dataset.act
  if (act === "back") { ob.step--; renderOnboarding() }
  if (act === "next") { if (ob.step < OB_STEPS.length - 1) { ob.step++; renderOnboarding() } else finishOnboarding(true) }
  if (act === "skip") finishOnboarding(false)
})
obEl.addEventListener("change", (e) => {
  if (!ob) return
  const f = e.target.dataset.field
  if (f) ob.p[f] = e.target.type === "number" ? Math.max(Number(e.target.min) || 0, Number(e.target.value) || ob.p[f]) : e.target.value
  if (e.target.dataset.sound !== undefined) ob.p.pomo.sound = e.target.checked
  renderOnboarding()
})

/* ------------------------------------------------------------------ inspiration paper */

const insEl = $("inspire")
const insSave = debounce(() => saveState(), 400)

$("open-inspire").onclick = () => { if (book) { insEl.hidden = false; renderInspire(); insEl.querySelector("#ins-text")?.focus() } }
function closeInspire() { saveState(); saveState.flush(); insEl.hidden = true }

/** A little Markdown for the summary: ## headings, - lists, paragraphs. */
function miniMd(md) {
  // line by line: a heading, a run of "- " items, or a run of text lines
  let html = "", list = [], para = []
  const flush = () => {
    if (para.length) html += `<p>${esc(para.join(" "))}</p>`
    if (list.length) html += `<ul>${list.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`
    para = []; list = []
  }
  for (const raw of String(md ?? "").split("\n")) {
    const l = raw.trim()
    if (!l) flush()
    else if (/^#{1,4}\s/.test(l)) { flush(); html += `<h4>${esc(l.replace(/^#+\s*/, ""))}</h4>` }
    else if (/^[-*]\s/.test(l)) { if (para.length) flush(); list.push(l.slice(2)) }
    else { if (list.length) flush(); para.push(l) }
  }
  flush()
  return html
}

function renderInspire() {
  const I = (S.inspire ??= { text: "", assumptions: [] })
  const open = I.assumptions.filter((a) => !a.answer)
  const decided = I.assumptions.filter((a) => a.answer)
  const card = (a) => `<article class="asm ${esc(a.answer)}" data-id="${esc(a.id)}">
      <span class="asm-area">${esc(a.area ?? "")}</span><p>${esc(a.text)}</p>
      <div class="asm-act"><button data-ans="yes" aria-pressed="${a.answer === "yes"}">Yes</button><button data-ans="no" aria-pressed="${a.answer === "no"}">No</button>${a.answer ? `<button data-ans="" title="Undecide">↺</button>` : ""}</div>
    </article>`
  insEl.innerHTML = `
    <div class="sheet-head">
      <div><span class="sheet-kicker">The book · ${esc(book.name)}</span><h2 class="arc-title">Inspiration paper</h2></div>
      <div class="sheet-tools"><button class="chip" data-act="map">Mind map</button><span class="saved-label" data-saved>${savedLabel()}</span><button class="chip strong" data-act="close">Done</button></div>
    </div>
    <p class="sheet-note">Think out loud. Ramble, contradict yourself, ask yourself questions (you can dictate: press fn twice). “Sort my thoughts” pulls out what you seem to be assuming; say yes or no to each, then get the whole picture back as one summary.</p>
    <div class="ins-grid">
      <section class="ins-paper">
        <textarea id="ins-text" placeholder="I keep seeing her at the window at six in the morning. Maybe the whole book is the week before she signs it. I don't think Hale is the villain, he's just tired…">${esc(I.text)}</textarea>
        <div class="ins-tools"><span class="hint-sm">${I.text.trim() ? `${P.countWords(I.text).toLocaleString("en-GB")} words` : "Write a few lines first"}</span><button class="chip strong" data-act="sort" ${I.busy || !I.text.trim() ? "disabled" : ""}>${I.busy === "sort" ? "Sorting…" : I.assumptions.length ? "Sort again" : "Sort my thoughts"}</button></div>
      </section>
      <section class="ins-side">
        <h3 class="ins-h">To decide <span>${open.length}</span></h3>
        ${open.map(card).join("") || `<p class="hint-sm">${I.assumptions.length ? "All decided. Sort again after writing more, or summarize." : "Nothing sorted yet."}</p>`}
        ${decided.length ? `<h3 class="ins-h">Decided <span>${decided.length}</span></h3>${decided.map(card).join("")}` : ""}
        <button class="chip strong ins-sum" data-act="summary" ${I.busy || !decided.length ? "disabled" : ""}>${I.busy === "summary" ? "Writing your summary…" : I.summary ? "Rewrite the summary" : "Summarize my story"}</button>
        ${!decided.length && I.assumptions.length ? `<p class="hint-sm">Say yes or no to a thought or two first.</p>` : ""}
      </section>
    </div>
    ${I.summary ? `<section class="ins-summary"><h3 class="ins-h">Your story, so far</h3>${miniMd(I.summary)}
      ${I.themes?.length ? `<div class="ins-tags"><span>themes</span>${I.themes.map((t) => `<i>${esc(t)}</i>`).join("")}</div>` : ""}
      ${I.open?.length ? `<div class="ins-tags open"><span>still open</span>${I.open.map((t) => `<i>${esc(t)}</i>`).join("")}</div>` : ""}</section>` : ""}`
}

insEl.addEventListener("input", (e) => {
  if (e.target.id !== "ins-text") return
  S.inspire.text = e.target.value
  insEl.querySelector(".ins-tools .hint-sm").textContent = e.target.value.trim() ? `${P.countWords(e.target.value).toLocaleString("en-GB")} words` : "Write a few lines first"
  insEl.querySelector("[data-act=sort]").disabled = !!S.inspire.busy || !e.target.value.trim()
  insSave()
})

insEl.addEventListener("click", async (e) => {
  const I = S.inspire
  const t = e.target.closest("button")
  if (!t) return
  const asm = I.assumptions.find((a) => a.id === t.closest(".asm")?.dataset.id)
  if (asm && t.dataset.ans !== undefined) { asm.answer = t.dataset.ans === asm.answer ? null : t.dataset.ans || null; renderInspire(); return insSave() }
  const act = t.dataset.act
  if (act === "close") return closeInspire()
  if (act === "map") { closeInspire(); return openMindmap() }
  if ((act === "sort" || act === "summary") && !I.busy) {
    if (!hasKey && window.webkit) return showError(new Error("No API key yet. Open Settings (⌘,) and add your Claude key."))
    I.busy = act
    renderInspire()
    const decided = I.assumptions.filter((a) => a.answer)
    try {
      if (act === "sort") {
        const out = P.parseJSON(await generate(P.inspireSort({ text: I.text, decided, digest: S.digest })))
        const seen = new Set(I.assumptions.map((a) => a.text.toLowerCase()))
        // undecided ones from an earlier sort are replaced; decided ones stay
        I.assumptions = [...decided, ...(out?.assumptions ?? []).filter((a) => a.text && !seen.has(a.text.toLowerCase())).map((a) => ({ id: uid(), text: a.text, area: a.area, answer: null }))]
      } else {
        const out = P.parseJSON(await generate(P.inspireSummary({ text: I.text, decided, digest: S.digest, name: book.name })))
        if (out?.summary) Object.assign(I, { summary: out.summary, themes: out.themes ?? [], open: out.open ?? [], summaryAt: Date.now() })
      }
    } catch (err) { showError(err) }
    delete I.busy
    if (!insEl.hidden) renderInspire()
    saveState()
  }
})
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !insEl.hidden) closeInspire() })

/* ------------------------------------------------------------------ mind map */

const mapEl = $("mindmap")
let mapView = null // viewBox [x, y, w, h]

$("open-map").onclick = () => openMindmap()
function openMindmap() { if (!book) return; mapEl.hidden = false; mapView = null; renderMindmap() }

function renderMindmap() {
  const tree = X.mindmapTree({ name: book.name, inspire: S.inspire, characters: S.characters, plot: S.plot, world: S.world, ledger: S.ledger, chapters: book.chapters })
  const nodes = X.layoutTree(tree)
  const R = Math.max(...nodes.map((n) => Math.hypot(n.x, n.y))) + 260
  mapView ??= [-R, -R * 0.72, 2 * R, 2 * R * 0.72]
  const deg = (a) => (a * 180) / Math.PI
  const branchOf = (n) => { while (n.parent?.parent) n = n.parent; return n }
  const tops = nodes.filter((n) => n.depth === 1)
  const shade = (n) => (n.depth ? 0.45 + 0.55 * ((tops.indexOf(branchOf(n)) % 3) / 2) : 1)
  const edge = (n) => {
    const p = n.parent
    const mx = (p.x + n.x) / 2, my = (p.y + n.y) / 2
    return `<path class="mm-edge d${n.depth}" style="opacity:${shade(n)}" d="M${p.x.toFixed(1)},${p.y.toFixed(1)} Q${(p.depth ? mx : n.x * 0.5).toFixed(1)},${(p.depth ? my : n.y * 0.5).toFixed(1)} ${n.x.toFixed(1)},${n.y.toFixed(1)}"/>`
  }
  const label = (n, i) => {
    if (n.depth === 0) return `<g class="mm-node root" data-i="${i}"><circle r="54"/><text text-anchor="middle" dy="5">${esc(n.label)}</text></g>`
    if (n.depth === 1) return `<g class="mm-node d1" data-i="${i}" transform="translate(${n.x.toFixed(1)},${n.y.toFixed(1)})"><rect x="${-n.label.length * 4.4 - 12}" y="-13" width="${n.label.length * 8.8 + 24}" height="26" rx="13"/><text text-anchor="middle" dy="4">${esc(n.label)}</text></g>`
    const left = Math.cos(n.angle) < 0
    return `<g class="mm-node d${Math.min(n.depth, 3)}" data-i="${i}" transform="translate(${n.x.toFixed(1)},${n.y.toFixed(1)}) rotate(${deg(n.angle) + (left ? 180 : 0)})"><circle r="3"/><text x="${left ? -8 : 8}" dy="4" text-anchor="${left ? "end" : "start"}">${esc(n.label)}</text></g>`
  }
  const empty = nodes.length < 2
  mapEl.innerHTML = `
    <div class="sheet-head">
      <div><span class="sheet-kicker">The book · ${esc(book.name)}</span><h2 class="arc-title">Mind map</h2></div>
      <div class="sheet-tools"><button class="chip" data-act="inspire">Inspiration paper</button><button class="chip" data-act="fit">Fit</button><button class="chip strong" data-act="close">Done</button></div>
    </div>
    <p class="sheet-note">Drawn from your inspiration summary, the cast, the arc, the world notes and what Atelier remembers of each chapter. It redraws every time you open it. Scroll to zoom, drag to move, click a node to read it in full.</p>
    <div class="mm-wrap ${empty ? "empty" : ""}">${empty ? `<div class="mm-empty"><p class="hint-sm">Nothing to map yet. Write in the inspiration paper and summarize it, find your characters, or plant points on the arc.</p><button class="chip" data-act="inspire">Open the inspiration paper</button></div>` : ""}<svg class="mm" id="mm-svg" viewBox="${mapView.join(" ")}" role="img" aria-label="Mind map of the book">
      ${nodes.filter((n) => n.parent).map(edge).join("")}
      ${nodes.map(label).join("")}
    </svg><div class="mm-read" id="mm-read" hidden></div></div>`
  mapEl._nodes = nodes
}

mapEl.addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act
  if (act === "close") { mapEl.hidden = true; return }
  if (act === "inspire") { mapEl.hidden = true; return $("open-inspire").click() }
  if (act === "fit") { mapView = null; return renderMindmap() }
  const g = e.target.closest(".mm-node")
  const read = $("mm-read")
  if (g && read && !mapDrag?.moved) {
    const n = mapEl._nodes[Number(g.dataset.i)]
    const path = []
    for (let x = n; x; x = x.parent) path.unshift(x.label)
    read.hidden = false
    read.innerHTML = `<span>${esc(path.slice(1, -1).join(" › "))}</span><p>${esc(n.full)}</p>`
  }
})
let mapDrag = null
mapEl.addEventListener("pointerdown", (e) => {
  const svg = e.target.closest("#mm-svg")
  if (!svg) return
  mapDrag = { x: e.clientX, y: e.clientY, v: [...mapView], moved: false, svg }
})
addEventListener("pointermove", (e) => {
  if (!mapDrag) return
  const s = mapDrag.v[2] / mapDrag.svg.clientWidth
  const dx = e.clientX - mapDrag.x, dy = e.clientY - mapDrag.y
  if (Math.abs(dx) + Math.abs(dy) > 3) mapDrag.moved = true
  mapView = [mapDrag.v[0] - dx * s, mapDrag.v[1] - dy * s, mapDrag.v[2], mapDrag.v[3]]
  mapDrag.svg.setAttribute("viewBox", mapView.join(" "))
})
addEventListener("pointerup", () => { setTimeout(() => (mapDrag = null), 0) })
mapEl.addEventListener("wheel", (e) => {
  const svg = e.target.closest("#mm-svg")
  if (!svg) return
  e.preventDefault()
  const k = Math.exp(e.deltaY * 0.0015)
  const r = svg.getBoundingClientRect()
  const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height
  const [x, y, w, h] = mapView
  const nw = Math.min(8000, Math.max(200, w * k)), nh = (nw / w) * h
  mapView = [x + (w - nw) * fx, y + (h - nh) * fy, nw, nh]
  svg.setAttribute("viewBox", mapView.join(" "))
}, { passive: false })
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !mapEl.hidden) mapEl.hidden = true })

/* ------------------------------------------------------------------ timer: pomodoro and stopwatch */

const tmEl = $("timer")
let T = null
let tick = null

function resetTimer(kind = T?.kind ?? "pomo") {
  clearInterval(tick); tick = null
  T = { kind, phase: "work", done: 0, running: false, endsAt: 0, left: prefs.pomo.work * 60000, start: 0, acc: 0, words0: null }
  renderTimer()
}

const bookWordsNow = () => book?.chapters.reduce((n, c) => n + P.countWords(c.text), 0) ?? 0

function startTimer() {
  if (T.running) return
  T.running = true
  if (T.kind === "pomo") T.endsAt = Date.now() + T.left
  else T.start = Date.now()
  if (T.words0 === null && (T.kind === "watch" || T.phase === "work")) T.words0 = bookWordsNow()
  tick ??= setInterval(stepTimer, 500)
  renderTimer()
}
function pauseTimer() {
  if (!T.running) return
  T.running = false
  if (T.kind === "pomo") T.left = Math.max(0, T.endsAt - Date.now())
  else T.acc += Date.now() - T.start
  renderTimer()
}

function stepTimer() {
  if (T.running && T.kind === "pomo" && Date.now() >= T.endsAt) endPhase(true)
  else renderTimer()
}

function endPhase(natural) {
  const was = T.phase
  const n = X.nextPhase(T.phase, T.done, prefs.pomo)
  if (natural) {
    chime()
    const w = T.words0 !== null ? bookWordsNow() - T.words0 : 0
    toast(was === "work" ? `Focus done${w > 0 ? `: ${w.toLocaleString("en-GB")} words` : ""}. ${n.phase === "long" ? "Long" : "Short"} break, ${X.phaseMinutes(n.phase, prefs.pomo)} min.` : "Break's over. Back to the page.")
  }
  Object.assign(T, n, { left: X.phaseMinutes(n.phase, prefs.pomo) * 60000, running: false })
  if (was === "work") T.words0 = null
  if (natural && prefs.pomo.autoStart) startTimer()
  else renderTimer()
}

function timerText() {
  if (T.kind === "watch") return X.clock(T.acc + (T.running ? Date.now() - T.start : 0))
  return X.clock(T.running ? T.endsAt - Date.now() : T.left)
}

const PHASE = { work: "focus", short: "short break", long: "long break" }
function renderTimer() {
  const chip = $("timer-chip")
  const active = T.running || (T.kind === "pomo" ? T.left !== prefs.pomo.work * 60000 || T.done : T.acc > 0)
  chip.innerHTML = active ? `<i class="tm-dot ${T.running ? "on" : ""} ${T.phase}"></i>${timerText()}` : "Timer"
  chip.classList.toggle("running", T.running)
  if (tmEl.hidden) return
  const w = T.words0 !== null ? Math.max(0, bookWordsNow() - T.words0) : null
  tmEl.innerHTML = `
    <div class="tm-tabs"><button data-kind="pomo" class="${T.kind === "pomo" ? "on" : ""}">Pomodoro</button><button data-kind="watch" class="${T.kind === "watch" ? "on" : ""}">Stopwatch</button></div>
    <div class="tm-clock ${T.kind === "pomo" ? T.phase : ""}">${timerText()}</div>
    ${T.kind === "pomo" ? `<div class="tm-phase">${PHASE[T.phase]} · <span class="tm-cycle">${Array.from({ length: prefs.pomo.every }, (_, i) => `<i class="${i < T.done % prefs.pomo.every ? "on" : ""}"></i>`).join("")}</span> ${T.done} done</div>` : `<div class="tm-phase">writing time</div>`}
    <div class="tm-act">
      <button class="chip strong" data-act="${T.running ? "pause" : "start"}">${T.running ? "Pause" : "Start"}</button>
      <button class="chip" data-act="reset">Reset</button>
      ${T.kind === "pomo" ? `<button class="chip" data-act="skip" title="End this ${PHASE[T.phase]} now">Skip</button>` : ""}
    </div>
    ${w !== null ? `<p class="tm-words">${w.toLocaleString("en-GB")} words this ${T.kind === "pomo" ? "focus" : "session"}</p>` : ""}
    <button class="tm-settings" data-act="settings">${prefs.pomo.work} / ${prefs.pomo.short} / ${prefs.pomo.long} min · timer settings</button>`
}

$("timer-chip").onclick = () => { tmEl.hidden = !tmEl.hidden; $("timer-chip").setAttribute("aria-expanded", String(!tmEl.hidden)); renderTimer() }
tmEl.addEventListener("click", (e) => {
  const t = e.target.closest("button")
  if (!t) return
  if (t.dataset.kind && t.dataset.kind !== T.kind) { resetTimer(t.dataset.kind); tmEl.hidden = false; return renderTimer() }
  const act = t.dataset.act
  if (act === "start") startTimer()
  if (act === "pause") pauseTimer()
  if (act === "reset") resetTimer()
  if (act === "skip") endPhase(false)
  if (act === "settings") { tmEl.hidden = true; openSettings("timer") }
})
document.addEventListener("pointerdown", (e) => { if (!tmEl.hidden && !e.target.closest("#timer, #timer-chip")) { tmEl.hidden = true; $("timer-chip").setAttribute("aria-expanded", "false") } })

let audio = null
function chime(force = false) {
  if (!prefs.pomo.sound && !force) return
  try {
    audio ??= new AudioContext()
    const t0 = audio.currentTime
    for (const [f, at] of [[880, 0], [1318.5, 0.18]]) {
      const o = audio.createOscillator(), g = audio.createGain()
      o.type = "sine"; o.frequency.value = f
      g.gain.setValueAtTime(0, t0 + at)
      g.gain.linearRampToValueAtTime(0.25 * prefs.pomo.volume, t0 + at + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 1.4)
      o.connect(g).connect(audio.destination)
      o.start(t0 + at); o.stop(t0 + at + 1.5)
    }
  } catch { /* no audio: the toast still says it */ }
}

/* ------------------------------------------------------------------ start the desk */

resetTimer()
call("prefs").then((json) => {
  prefs = X.mergePrefs(json ? JSON.parse(json) : null)
  applyPrefs(); resetTimer()
  if (!prefs.onboarded) startOnboarding()
}).catch(showError)

/* ------------------------------------------------------------------ screenplay chapters */
// One contenteditable page; each element is a line of it. Enter and Tab move between elements the
// way Final Draft does, ⌘1–⌘7 set the element, and names and places complete as you type.

let scEls = [] // [{ type, text }] of the open script chapter, empty elements included
let scOther = [] // elements of the book's other script chapters, for names and places
let hint = ""
const scRoot = () => pageEl.querySelector(".script-page")
const scLines = () => [...(scRoot()?.children ?? [])]
const elType = (el) => SC.TYPES.find((t) => el.classList.contains(t)) ?? "action"

function renderScript() {
  scEls = SC.parse(chapter().text)
  if (!scEls.length) scEls = [{ type: "scene", text: "" }]
  scOther = book.chapters.filter((c) => c.file !== S.current && SC.isScript(c.text)).flatMap((c) => SC.parse(c.text))
  paintScript()
}

function paintScript(focus = null, offset = 0) {
  pageEl.classList.add("script")
  $("flight").classList.add("script")
  pageEl.innerHTML = `<div class="script-page" contenteditable="plaintext-only" spellcheck="${prefs.spellcheck}" role="textbox" aria-multiline="true" aria-label="Screenplay">${scEls.map((e) => `<div class="se ${esc(e.type)}">${esc(e.text) || "<br>"}</div>`).join("")}</div>`
  if (focus != null) placeCaret(focus, offset)
  renderElBar()
}

/** The page as elements; text typed straight into the page (after select-all, delete) becomes action. */
function readScript() {
  return [...(scRoot()?.childNodes ?? [])].flatMap((n) => n.nodeType === 1 ? [{ type: elType(n), text: blockText(n) }] : n.nodeType === 3 && n.data.trim() ? [{ type: "action", text: n.data }] : [])
}

function caretInfo() {
  const sel = getSelection()
  if (!sel?.rangeCount) return null
  const node = sel.focusNode
  const el = (node?.nodeType === 1 ? node : node?.parentElement)?.closest(".se")
  if (!el || !pageEl.contains(el)) return null
  const r = document.createRange()
  r.selectNodeContents(el)
  r.setEnd(sel.focusNode, sel.focusOffset)
  return { el, i: scLines().indexOf(el), offset: r.toString().length, len: blockText(el).length, collapsed: sel.isCollapsed }
}

function placeCaret(i, offset) {
  const el = scLines()[i]
  if (!el) return
  scRoot().focus()
  const r = document.createRange()
  let left = offset, done = false
  const walk = (n) => { for (const c of n.childNodes) { if (done) return; if (c.nodeType === 3) { if (left <= c.data.length) { r.setStart(c, left); done = true; return } left -= c.data.length } else walk(c) } }
  walk(el)
  if (!done) r.selectNodeContents(el)
  r.collapse(done || offset === 0)
  getSelection().removeAllRanges()
  getSelection().addRange(r)
  el.scrollIntoView({ block: "nearest" })
}

function saveScript() {
  const c = chapter()
  if (!c) return
  c.text = SC.withMark(SC.serialize(scEls))
  $("save-state").textContent = "…"
  saveChapter()
  renderCounter()
}

const knownNow = () => SC.known([...scOther, ...scEls], S.characters.flatMap((c) => [c.name.split(/\s+/)[0], c.name]))

function updateHint() {
  scRoot()?.querySelectorAll("[data-hint]").forEach((el) => el.removeAttribute("data-hint"))
  hint = ""
  const at = caretInfo()
  scLines().forEach((el) => el.classList.toggle("cur", el === at?.el))
  renderElBar(at)
  if (!at || !at.collapsed || at.offset !== at.len) return
  hint = SC.complete(elType(at.el), blockText(at.el), knownNow())
  if (hint) at.el.dataset.hint = hint
}

/** Takes the grey completion. A completion ending in a space (INT. , KITCHEN - ) keeps you in the element. */
function acceptHint(at) {
  const e = scEls[at.i]
  e.text = (e.text + hint).toUpperCase() // completions are only offered on capitals elements
  const stay = hint.endsWith(" ")
  hint = ""
  return stay
}

function setType(at, type) {
  scEls = readScript()
  if (!scEls[at.i]) return
  scEls[at.i].type = type
  saveScript()
  paintScript(at.i, at.offset)
  updateHint()
}

pageEl.addEventListener("keydown", (e) => {
  if (!pageEl.classList.contains("script")) return
  const at = caretInfo()
  if (!at) return
  if (e.metaKey && !e.shiftKey && /^[1-7]$/.test(e.key)) { e.preventDefault(); return setType(at, SC.TYPES[Number(e.key) - 1]) }
  if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
  if (e.key === "Escape" && hint) { e.preventDefault(); hint = ""; at.el.removeAttribute("data-hint"); return }
  if (e.key === "ArrowRight" && hint && at.offset === at.len) {
    e.preventDefault(); scEls = readScript(); acceptHint(at); saveScript(); paintScript(at.i, scEls[at.i].text.length); return updateHint()
  }
  if (e.key !== "Enter" && e.key !== "Tab") return
  if (e.key === "Enter" && e.shiftKey) return // a line break inside the element
  e.preventDefault()
  scEls = readScript()
  const cur = scEls[at.i]
  if (!cur) return
  let off = Math.min(at.offset, cur.text.length)
  if (hint && at.offset === at.len && !e.shiftKey) {
    if (acceptHint(at)) { saveScript(); paintScript(at.i, cur.text.length); return updateHint() }
    off = cur.text.length
  }
  const empty = !cur.text.trim()
  let focus = at.i, offset = 0
  if (e.key === "Tab") {
    if (empty) cur.type = (e.shiftKey ? SC.EMPTY_SHIFT_TAB : SC.EMPTY_TAB)[cur.type]
    else if (e.shiftKey) return
    else { scEls.splice(at.i + 1, 0, { type: SC.TAB[cur.type], text: "" }); focus = at.i + 1 }
  } else if (empty) {
    if (cur.type === "action") return
    cur.type = "action" // Enter on an empty line leaves dialogue, the way Final Draft does
  } else {
    scEls.splice(at.i + 1, 0, { type: off === 0 ? cur.type : SC.ENTER[cur.type], text: cur.text.slice(off) })
    cur.text = cur.text.slice(0, off)
    focus = at.i + 1
  }
  saveScript()
  paintScript(focus, offset)
  updateHint()
})

pageEl.addEventListener("input", () => {
  if (!pageEl.classList.contains("script") || !chapter()) return
  const stray = [...(scRoot()?.childNodes ?? [])].some((n) => n.nodeType !== 1 || !n.classList.contains("se"))
  scEls = readScript()
  if (stray) { const at = caretInfo(); paintScript(Math.max(0, at?.i ?? scEls.length - 1), at?.offset ?? 0) }
  saveScript()
  updateHint()
})
pageEl.addEventListener("keyup", (e) => { if (pageEl.classList.contains("script") && !["Enter", "Tab"].includes(e.key)) updateHint() })
pageEl.addEventListener("mouseup", () => { if (pageEl.classList.contains("script")) updateHint() })

/** The element strip at the foot of the page: what you're in, what Enter and Tab make, and buttons to switch. */
function renderElBar(at = caretInfo()) {
  const bar = $("el-bar")
  if (!bar) return
  const type = at ? elType(at.el) : null
  const empty = at && !blockText(at.el).trim()
  bar.innerHTML = SC.TYPES.map((t, i) => `<button data-el="${t}" class="${t === type ? "on" : ""}" title="${SC.LABEL[t]} (⌘${i + 1})">${SC.LABEL[t]}</button>`).join("")
    + `<span class="el-keys">${type ? (empty ? `⇥ ${SC.LABEL[SC.EMPTY_TAB[type]]}${type !== "action" ? " · ↵ Action" : ""}` : `↵ ${SC.LABEL[SC.ENTER[type]]} · ⇥ ${SC.LABEL[SC.TAB[type]]}`) : ""}</span>`
}
document.addEventListener("mousedown", (e) => {
  const b = e.target.closest("#el-bar [data-el]")
  if (!b) return
  e.preventDefault() // keep the caret in the page
  const at = caretInfo()
  if (at) setType(at, b.dataset.el)
})

/* the Script chip: a chapter is prose or screenplay; switching only adds or removes the marker line */
function renderScriptChip() {
  const on = SC.isScript(chapter()?.text)
  const b = $("script-chip")
  b.hidden = !book
  b.setAttribute("aria-pressed", on)
  b.classList.toggle("on", on)
  b.textContent = on ? "Script ✓" : "Script"
}
// The chip never rewrites words in place. Prose with words in it is rewritten by Atelier into a new
// script chapter; turning a script back goes to the prose it came from (or makes a prose version).
$("script-chip").onclick = () => {
  const c = chapter()
  if (!c) return
  const was = c.text
  const script = SC.isScript(was)
  const empty = !SC.withoutMark(was).trim()
  const convert = (form) => {
    toggleConvert(true, "transform")
    Object.assign(cv, { scope: "chapter", form, pov: "keep", tense: "keep", result: null })
    return runTransform()
  }
  if (script && !empty) {
    const source = S.sources?.[c.file]
    if (source && book.chapters.some((x) => x.file === source)) {
      S.current = source; resetTakes(); renderChapters(); renderText(); saveState()
      return toast(`Back to the original, “${source.replace(/\.md$/, "")}”. The screenplay stays as its own chapter.`)
    }
    return convert("prose")
  }
  if (!script && !empty && !SC.looksLikeFountain(was)) return convert("screenplay")
  c.text = script ? SC.withoutMark(was) : SC.withMark(was) // empty, or already written as a screenplay: just mark it
  saveChapter(); saveChapter.flush()
  renderText()
  if (SC.isScript(c.text)) placeCaret(Math.max(0, scEls.length - 1), scEls.at(-1)?.text.length ?? 0)
  toast(SC.isScript(c.text) ? "This chapter is now a screenplay. ↵ and ⇥ move between elements, ⌘1–⌘7 pick one." : "This chapter is prose again.")
}

/* ------------------------------------------------------------------ convert: transform, export, import */

const cvEl = $("convert")
let cv = { tab: "transform", scope: "chapter", pov: "keep", tense: "keep", form: "keep", narrator: "", picked: "", run: null }

$("open-convert").onclick = () => toggleConvert()
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !cvEl.hidden && !cv.run) toggleConvert(false) })

function toggleConvert(show = cvEl.hidden, tab) {
  const sel = getSelection()
  const picked = sel && !sel.isCollapsed && pageEl.contains(sel.anchorNode) && !SC.isScript(chapter()?.text) ? sel.toString() : ""
  cvEl.hidden = !show
  if (!show) return
  $("review").hidden = $("branches").hidden = true
  if (tab) cv.tab = tab
  if (cv.result && cv.result.kind !== "selection") cv.result = null // a finished chapter or book was already shown
  cv.picked = picked.trim()
  if (cv.picked) cv.scope = "selection"
  else if (cv.scope === "selection" && !cv.result) cv.scope = "chapter"
  renderConvert()
  cvEl.focus()
}

function renderConvert() {
  const seg = (key, opts) => `<div class="cv-seg" role="radiogroup">${Object.entries(opts).map(([v, l]) => `<button data-k="${key}" data-v="${v}" class="${cv[key] === v ? "on" : ""}" role="radio" aria-checked="${cv[key] === v}">${l}</button>`).join("")}</div>`
  const head = `<div class="br-head"><span>Convert</span><button class="x" data-act="close" aria-label="Close">×</button></div>
    <div class="cv-tabs">${["transform", "export", "import"].map((t) => `<button data-tab="${t}" class="${cv.tab === t ? "on" : ""}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div>`
  let body = ""
  if (cv.tab === "transform") {
    if (!book) body = `<p class="rv-scope">Open a book first.</p>`
    else if (cv.run || cv.result) body = convertProgress()
    else {
      const needsNarrator = cv.pov !== "keep" && cv.pov !== "third" || cv.form === "journal"
      const scopes = { ...(cv.picked ? { selection: `Selection · ${P.countWords(cv.picked)} words` } : {}), chapter: "This chapter", book: `Whole book · ${book.chapters.length}` }
      body = `<p class="cv-l">What</p>${seg("scope", scopes)}
        <p class="cv-l">Point of view</p>${seg("pov", P.POV)}
        <p class="cv-l">Tense</p>${seg("tense", P.TENSE)}
        <p class="cv-l">Form</p>${seg("form", P.TFORM)}
        ${needsNarrator ? `<p class="cv-l">Through whose eyes</p><select class="cv-sel" data-k="narrator"><option value="">the viewpoint character</option>${S.characters.map((c) => `<option ${cv.narrator === c.name ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select>` : ""}
        <p class="rv-scope">${{ selection: "You'll see the new version here, to keep in place of the selection or drop.", chapter: "Atelier writes it as a new chapter after the others. This one stays as it is.", book: "Atelier writes a new book in Documents/Atelier, chapter by chapter, with your world and cast. This book stays as it is." }[cv.scope]}</p>
        <button class="chip strong" data-act="transform" ${P.transformLabel(cv) ? "" : "disabled"}>Transform</button>`
    }
  } else if (cv.tab === "export") {
    body = !book ? `<p class="rv-scope">Open a book first.</p>` : `<p class="cv-l">What</p>${seg("scope", { chapter: "This chapter", book: "Whole book" })}
      <p class="cv-l">Your name on the title page</p><input class="cv-sel" data-k="author" value="${esc(prefs.author ?? "")}" placeholder="optional">
      <div class="cv-formats">${[["pdf", "PDF", "Script chapters in screenplay format, prose as a manuscript"], ["docx", "Word", ".docx, same layout"], ["fdx", "Final Draft", ".fdx; prose comes in as action"], ["fountain", "Fountain", "plain-text screenplay"], ["md", "Markdown", "the chapters as they are"], ["txt", "Plain text", "scripts laid out in columns"]].map(([f, n, d]) => `<button data-export="${f}"><b>${n}</b><small>${d}</small></button>`).join("")}</div>`
  } else {
    body = `<p class="rv-scope">Atelier reads a PDF, Word (.docx), Final Draft (.fdx), Fountain, Markdown or text file and makes a new book from it in Documents/Atelier, split into chapters. A screenplay comes in as a script chapter. The file you pick is only read, never changed.</p>
      <button class="chip strong" data-act="import">Choose a file…</button>`
  }
  cvEl.innerHTML = head + `<div class="cv-body">${body}</div>`
}

function convertProgress() {
  const r = cv.result ?? {}
  return `<p class="cv-l">${esc(cv.run ? cv.status ?? "Writing…" : r.done ?? "")}</p>
    <div class="cv-out" id="cv-out">${esc(cv.out ?? "")}${cv.run ? '<span class="cursor"></span>' : ""}</div>
    <div class="br-actions">${cv.run ? `<button class="chip" data-act="stop">Stop</button>` : r.kind === "selection" ? `<button class="chip" data-act="drop">Drop</button><button class="chip strong" data-act="keep">Keep it</button>` : `<button class="chip strong" data-act="again">Done</button>`}</div>`
}

cvEl.addEventListener("click", async (e) => {
  const t = e.target.closest("button")
  if (!t) return
  if (t.dataset.tab) { cv.tab = t.dataset.tab; return renderConvert() }
  if (t.dataset.k) { cv[t.dataset.k] = t.dataset.v; return renderConvert() }
  if (t.dataset.export) return exportAs(t.dataset.export)
  const act = t.dataset.act
  if (act === "close") return toggleConvert(false)
  if (act === "transform") return runTransform()
  if (act === "stop") { cv.run?.cancel(); cv.stopped = true; return }
  if (act === "import") return importFile()
  if (act === "keep") return keepTransformed()
  if (act === "drop" || act === "again") { cv.result = null; cv.out = ""; return renderConvert() }
})
cvEl.addEventListener("change", (e) => {
  const k = e.target.dataset.k
  if (k === "narrator") cv.narrator = e.target.value
  if (k === "author") setPref("author", e.target.value.trim())
})

/** One conversion call, streamed into the drawer. */
async function convertOne(text, fromScript) {
  const req = P.transform({ text: SC.withoutMark(text), pov: cv.pov, tense: cv.tense, form: cv.form, narrator: cv.narrator, fromScript, characters: S.characters })
  cv.out = ""
  const h = generate(req, (_, full) => { cv.out = full; const o = $("cv-out"); if (o) { o.textContent = full; o.scrollTop = o.scrollHeight } })
  cv.run = h
  renderConvert()
  try { return P.unfence(await h) } finally { cv.run = null }
}

/** The converted text as a chapter: a screenplay gets the marker and clean Fountain. */
function asChapterText(out, fromScript) {
  // models sometimes bold the cues or wrap scene headings in Markdown: Fountain wants neither
  const fountain = () => out.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#{1,6}\s+(?=(INT|EXT|EST|I\/E)[. ])/gim, "")
  return cv.form === "screenplay" || (cv.form === "keep" && fromScript) ? SC.withMark(SC.serialize(SC.parse(fountain()))) : out.trim() + "\n"
}

async function runTransform() {
  if (noKey()) return keyPanel(cvEl, "Convert", "transform your text")
  const label = P.transformLabel(cv)
  cv.stopped = false
  cv.result = null
  try {
    if (cv.scope === "selection") {
      cv.status = `Rewriting the selection: ${label}…`
      const out = await convertOne(cv.picked, false)
      if (cv.stopped) throw new Error("Stopped. Nothing was changed.")
      cv.result = { kind: "selection", quote: cv.picked, file: S.current, out, done: `Selection, ${label}. Keep it to put it in place of the original.` }
    } else if (cv.scope === "chapter") {
      const c = chapter()
      cv.status = `${F.titleOf(c)}: ${label}…`
      const out = await convertOne(c.text, SC.isScript(c.text))
      if (cv.stopped) throw new Error("Stopped. Nothing was written.")
      const file = await addChapter(`${F.titleOf(c)} — ${label}`, asChapterText(out, SC.isScript(c.text)))
      ;(S.sources ??= {})[file] = c.file // so the Script chip can take you back to the original
      saveState()
      cv.result = { kind: "chapter", done: `Written as a new chapter: ${file.replace(/\.md$/, "")}. The original is unchanged.` }
    } else {
      const from = book, made = []
      for (const [i, c] of from.chapters.entries()) {
        if (!c.text.trim()) continue
        cv.status = `Chapter ${i + 1} of ${from.chapters.length}: ${F.titleOf(c)}…`
        const out = await convertOne(c.text, SC.isScript(c.text))
        if (cv.stopped) throw new Error("Stopped. No book was made.")
        made.push({ file: c.file, text: asChapterText(out, SC.isScript(c.text)) })
      }
      const state = JSON.stringify({ ...FRESH(), world: S.world, characters: S.characters, dials: S.dials, form: S.form, plot: S.plot, current: made[0]?.file ?? null }, null, 2)
      if (await openBook("newBook", { name: `${from.name} — ${label}`, chapters: made, state })) {
        cv.result = { kind: "book", done: `Opened “${book.name}”, a new book in Documents/Atelier. “${from.name}” is unchanged on your shelf.` }
      }
    }
  } catch (err) { cv.result = null; cv.stopped ? toast(err.message) : showError(err) }
  renderConvert()
}

/** A new chapter after the others, saved before it's shown. Returns its file name. */
async function addChapter(title, text) {
  await saveChapter.flush()
  const base = title.replace(/[\/:\\\s]+/g, " ").replace(/^[.\s]+/, "").trim().slice(0, 80)
  let file = `${base}.md`, n = 2
  while (book.chapters.some((c) => c.file === file)) file = `${base} ${n++}.md`
  await call("saveChapter", { file, text })
  book.chapters.push({ file, text })
  S.current = file
  resetTakes(); renderChapters(); renderText(); saveState()
  return file
}

function keepTransformed() {
  const r = cv.result
  const c = book.chapters.find((x) => x.file === r.file)
  const at = c ? P.locate(c.text, r.quote) : -1
  if (at < 0) return showError(new Error("That passage has changed since, so the new version can't be put in its place. Copy it from here instead."))
  if (S.current !== r.file) { S.current = r.file; renderChapters() }
  c.text = c.text.slice(0, at) + r.out.trim() + c.text.slice(at + r.quote.length)
  saveChapter(); renderText()
  cv.result = null; cv.out = ""
  toast("Kept. The old version is in this chapter's backup.")
  toggleConvert(false)
}

async function exportAs(fmt) {
  const scope = cv.scope === "book" ? "book" : "chapter"
  const chs = scope === "book" ? book.chapters.filter((c) => c.text.trim()) : [chapter()]
  if (!chs.length || !chs[0]) return showError(new Error("Nothing to export yet."))
  const title = scope === "book" ? book.name : F.titleOf(chs[0])
  const opts = { title, author: prefs.author ?? "", words: chs.reduce((n, c) => n + P.countWords(SC.withoutMark(c.text)), 0) }
  const out = {
    pdf: () => ({ ext: "pdf", pages: F.pdfPages(chs, opts) }),
    docx: () => ({ ext: "docx", base64: F.base64(F.toDocx(chs, opts)) }),
    fdx: () => ({ ext: "fdx", text: F.toFdx(chs, opts) }),
    fountain: () => ({ ext: "fountain", text: F.toFountain(chs, opts) }),
    md: () => ({ ext: "md", text: F.toMarkdown(chs) }),
    txt: () => ({ ext: "txt", text: F.toText(chs, opts) }),
  }[fmt]()
  try {
    const path = await call("exportFile", { name: scope === "book" ? book.name : `${book.name} — ${title}`, ...out })
    if (path) toast(`Exported ${path.split("/").pop()}`)
  } catch (e) { showError(e) }
}

/** Reads a file (the Mac only reads it), converts it here, and opens it as a new book in Documents/Atelier. */
async function importFile() {
  try {
    const raw = await call("importFile")
    if (!raw) return
    const chapters = F.chapterFiles(F.fromImport(raw))
    if (!chapters.length) throw new Error("Atelier found no text in that file. A scanned PDF holds pictures of pages, not text.")
    if (await openBook("newBook", { name: raw.name, chapters })) {
      cvEl.hidden = true
      $("shelf").hidden = true
      welEl.hidden = true
      toast(`Imported “${raw.name}”: ${chapters.length} chapter${chapters.length === 1 ? "" : "s"}${chapters.some((c) => SC.isScript(c.text)) ? ", as a screenplay" : ""}. Saved in Documents/Atelier; the original file is untouched.`)
    }
  } catch (e) { showError(e) }
}
$("empty-import").onclick = () => importFile()
