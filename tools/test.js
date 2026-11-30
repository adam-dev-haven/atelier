// bun tools/test.js — the pure parts of the interface: prompts and the Markdown round trip.
import * as P from "../web/js/prompts.js"
import * as B from "../web/js/blocks.js"
import * as X from "../web/js/extras.js"
import * as SC from "../web/js/script.js"
import * as F from "../web/js/formats.js"
import { readdirSync, readFileSync, writeFileSync, mkdtempSync } from "fs"
import { tmpdir } from "os"
import { spawnSync } from "child_process"

let pass = 0, fail = 0
const ok = (c, name) => (c ? pass++ : (fail++, console.log("FAIL", name)))

// every chapter of the real book survives display unchanged, byte for byte
const dir = process.argv[2]
if (dir) for (const f of readdirSync(dir).filter((f) => f.endsWith(".md"))) {
  const t = readFileSync(`${dir}/${f}`, "utf8")
  ok(B.join(B.split(t)) === t, `round trip ${f}`)
}
const sample = "# One\n\n> a\n>\n> b\n\n&nbsp;\n\n```\nx\n```\n\nShe sat.\n"
ok(B.join(B.split(sample)) === sample, "round trip sample")
const doc = B.split(sample)
ok(doc.blocks.map((b) => b.kind).join() === "h1,quote,break,code,para", "kinds")
ok(B.rebuild(doc.blocks[0], "Two") === "# Two", "heading rebuild")
ok(B.rebuild(doc.blocks[1], "a\n\nc") === "> a\n>\n> c", "quote rebuild")
ok(B.rebuild(doc.blocks[3], "y") === "```\ny\n```", "code rebuild")

ok(P.tokens(" one two\n\nthree").join("") === " one two\n\nthree", "tokens keep whitespace")
ok(P.tokens("a b c").length === 3, "token count")
ok(P.dialLine({ name: "tension", low: "relaxed", high: "strained", value: 0.9 }) === "tension: very strained (strong)", "dial strong")
ok(P.dialLine({ name: "pace", low: "compressed", high: "expanded", value: -0.2 }) === "pace: somewhat compressed (slight)", "dial slight")
ok(P.dialLine({ kind: "choice", name: "mode", options: ["a", "b"], choice: 1 }) === "mode: b (moderate)", "dial choice")
ok(P.parseJSON('```json\n{"a":1}\n```').a === 1, "json in fences")
ok(P.parseJSON("nope") === null, "json absent")
ok(P.storySoFar([{ file: "a", text: "A" }, { file: "b", text: "B" }, { file: "c", text: "C" }], "b") === "A\n\nB", "story stops at current chapter")
ok(P.storySoFar([{ file: "a", text: "x".repeat(50) }], "a", 10) === "…" + "x".repeat(10), "story truncates from the front")
const w = P.worldBlock([{ type: "rule", text: "No one sees the face twice", active: true }, { type: "clue", text: "the brass key", clue: "echo" }, { type: "fact", text: "off", active: false }])
ok(w.includes("WORLD RULES") && w.includes("echo it") && !w.includes("off"), "world block")
ok(P.guessType("I want the story to lead to a confession") === "toward", "guess toward")
ok(P.guessType("All systems shut down after the dockworkers took the building") === "fact", "guess fact")
const book2 = [{ file: "a", text: "First para.\n\nShe sat." }]
const req = P.continuation({ chapters: book2, currentFile: "a", world: [], dials: [{ name: "pace", low: "x", high: "y", value: 1, on: true }], characters: [{ name: "Clara", notes: "never cries" }] })
const tail = req.blocks.at(-1)
ok(tail.cache === false && tail.text.includes("CONTROLS\npace: very y (strong)") && tail.text.endsWith("She sat."), "continuation: changing parts in the uncached tail")
ok(req.blocks[0].cache && req.blocks[0].text.includes("First para.") && !req.blocks[0].text.includes("She sat"), "continuation: finished paragraphs cached")
ok(req.blocks.some((b) => b.cache && b.text.includes("notes: never cries")), "continuation: canon cached")
const cb = P.castBlock([{ name: "Clara", role: "Inspector", sheet: { pronouns: "she/her", ages: [{ age: "9", when: "Dover" }, { age: "31", when: "2034" }], mental: "anhedonic", arcType: "disillusionment", arcPoints: [{ at: 75, value: -4, label: "the Descent" }, { at: 12, value: 1, label: "the anomaly" }] } }, { name: "Nobody", sheet: {} }])
ok(cb.includes("Clara (she/her), Inspector") && cb.includes("ages: 9 — Dover; 31 — 2034") && cb.includes("mental state: anhedonic"), "sheet canon in prompt")
ok(cb.indexOf("12% +1 the anomaly") < cb.indexOf("75% -4 the Descent") && !cb.includes("Nobody"), "arc points sorted; empty characters left out")
const fs1 = P.fillSheet({ chapters: [{ file: "a", text: "x" }], currentFile: "a", character: { name: "M", sheet: { mental: "set" } }, world: [] })
ok(!fs1.system.includes("\"mental\"") && fs1.system.includes("\"emotional\""), "fill asks only for empty fields")
const fq = P.follow({ chapters: book2, currentFile: "a", world: [], dials: [], characters: [], complete: true })
ok(fq.tier === "live" && fq.system.includes("the rest of the sentence"), "follow: live tier, complete mode")

// pacing
const words = (n) => Array(n).fill("word").join(" ")
const form = { preset: "novel", label: "Novel", target: 1000, unit: "words", structure: "three-act" }
const pos = P.position([{ file: "a", text: words(420) }, { file: "b", text: words(500) }], "a", form)
ok(pos.written === 420 && Math.round(pos.pct) === 42 && pos.next[0] === 50, "position counts up to the current chapter")
const big = { ...form, target: 10000 }
const pb = P.pacingBlock({ chapters: [{ file: "a", text: words(3300) }], currentFile: "a", form: big, world: [{ type: "clue", text: "the key", clue: "payoff", plantedAt: 3000, active: true }], passageWords: 200 })
ok(pb.includes("next beat: FIRST PINCH") && pb.includes("do NOT reach it") === false && pb.includes("close"), "pacing: close beat")
ok(pb.includes("not ready to pay off") && pb.includes("echo it instead"), "pacing: clue must rest")
const far = P.pacingBlock({ chapters: [{ file: "a", text: words(1500) }], currentFile: "a", form: big, world: [], passageWords: 30 })
ok(far.includes("do NOT reach it"), "pacing: far beat is held back")
ok(P.targetWords({ target: 350, unit: "pages", wpp: 275 }) === 96250, "350 pages at 275 words a page")
ok(P.pacingBlock({ chapters: [], currentFile: "a", form: null, world: [] }) === "", "no form, no pacing")
ok(P.countWords("It's a dark — night, 2033.") === 5, "word count")

// time and plot
const tdoc = "one\n\n<!-- atelier:time −22 years | Dover -->\n\ntwo\n"
ok(B.join(B.split(tdoc)) === tdoc && B.split(tdoc).blocks[1].kind === "time", "time marker round trip")
ok(B.rebuild(B.split(tdoc).blocks[1], "+3 weeks") === "<!-- atelier:time +3 weeks -->", "time marker rebuild")
const tl = P.timeline([{ file: "a", text: "x\n\n<!-- atelier:time +3 weeks -->\n\ny\n\n<!-- atelier:time −22 years -->\n\nz\n\n<!-- atelier:time return -->" }])
ok(tl[0].clock === 504 && tl[1].back === 192720 && tl[2].back === 0 && tl[2].clock === 504, "timeline: forward advances, flashback doesn't, return clears")
ok(P.timeNow([{ file: "a", text: "<!-- atelier:time −2 years | Dover -->" }], "a").includes("flashback, 2 years before"), "time now")
const plotForm = { label: "Novel", target: 10000, unit: "words", structure: "three-act" }
const pl = P.pacingBlock({ chapters: [{ file: "a", text: words(2000) }], currentFile: "a", form: plotForm, world: [], plot: [{ at: 50, value: 3, text: "She runs the Descent" }, { at: 10, text: "The anomaly" }, { at: 23, text: "x", suggested: true }], passageWords: 200 })
ok(pl.includes("10%: The anomaly → has happened") && pl.includes("50% (high +3): She runs the Descent → later") && !pl.includes("23%:"), "plot: passed, later, suggestions excluded")
ok(P.continuation({ chapters: [{ file: "a", text: "x" }], currentFile: "a", world: [], dials: [], characters: [] }).system.includes("atelier:time"), "writer told about time markers")

// learning and digest
const s3 = [[{ about: "Clara", fact: "Clara grew up in Dover." }, { about: "x", fact: "The lift sells dental plans." }], [{ about: "Clara", fact: "Clara grew up in Dover, Kent." }], [{ about: "Hale", fact: "Hale came from Dutch customs." }]]
const agreed = P.agreedFacts(s3)
ok(agreed.length === 1 && agreed[0].fact.includes("Dover"), "facts: only what two of three samples agree on")
ok(P.similarity("Never explain a feeling", "never explain the feeling shown") > 0.6 && P.similarity("cats", "dogs") === 0, "similarity")
ok(P.tasteBlock({ profile: "Never explain. [3]", prefs: [{ text: "Cut adverbs", distilled: false }, { text: "old", distilled: true }] }).includes("Cut adverbs") && !P.tasteBlock({ profile: "x", prefs: [{ text: "old", distilled: true }] }).includes("old"), "taste block: profile plus undistilled")
const dArgs = { chapters: [{ file: "a", text: "Para one.\n\nShe sat." }], world: [{ id: "r", type: "rule", text: "Meridian, always", active: true }, { id: "f", type: "fact", text: "She is 31", active: true }], characters: [{ name: "Clara", notes: "signs" }], plot: [], ledger: {} }
const digest = { text: "DIGEST BODY", hash: P.hashText(P.digestSource(dArgs)) }
const withD = P.continuation({ ...dArgs, currentFile: "a", dials: [], digest })
const notes = withD.blocks.find((b) => b.text.includes("STORY DIGEST"))
ok(notes && notes.text.includes("Meridian, always") && !notes.text.includes("She is 31") && !notes.text.includes("notes: signs"), "fresh digest replaces facts and cast; rules stay verbatim")
const stale = P.continuation({ ...dArgs, world: [...dArgs.world, { id: "g", type: "fact", text: "new fact", active: true }], currentFile: "a", dials: [], digest })
ok(!stale.blocks.some((b) => b.text.includes("STORY DIGEST")) && stale.blocks.some((b) => b.text.includes("new fact")), "stale digest: everything in full")
const longCh = [{ file: "a", text: "x".repeat(130000) }, { file: "b", text: "now" }]
const cb2 = P.contextBlocks({ chapters: longCh, currentFile: "b", world: [], characters: [], ledger: { a: { summary: "Chapter A happened." } } })
ok(cb2.blocks.some((b) => b.text.startsWith("EARLIER CHAPTERS") && b.text.includes("Chapter A happened.")), "chapters beyond the window come back as summaries")

// branch cards
const bw = [{ id: "c1", type: "clue", text: "locker 12", active: true }, { id: "r1", type: "rule", text: "Meridian", active: true }]
const raw = [
  { hook: "a", axis: "reveal", probability: 0.9, touches: [{ ref: "c1" }] },
  { hook: "b", axis: "reveal", probability: 0.2, touches: [{ ref: "c1" }] },
  { hook: "c", axis: "withhold", probability: 0.5, touches: [{ ref: "zz" }] },
  { hook: "d", axis: "structure", probability: 0.3, touches: [{ ref: "r1" }] },
  { hook: "e", axis: "character-turn", probability: 0.1, touches: [{ ref: "c1" }] },
]
const picked = P.pickCards(raw, bw)
ok(picked.map((c) => c.hook).join() === "e,b,d", "cards: least obvious first, one per axis, must cite a real note")
ok(P.avoidDraft([{ hook: "x", axis: "reveal", refs: ["c1"] }, { hook: "y", axis: "structure", refs: ["c1"] }], bw)?.key === "ref:c1", "two no's on one note → draft rule about that note")
ok(P.avoidDraft([{ hook: "x", axis: "reveal", refs: [] }, { hook: "y", axis: "reveal", refs: [] }], bw)?.key === "axis:reveal", "two no's on one axis → draft rule about that axis")
ok(P.avoidDraft([{ hook: "x", axis: "reveal", refs: ["c1"] }], bw) === null, "one no is not a pattern")

// suggested edits and answers
ok(P.locate("She said “no” twice.", 'She said "no"') === 0 && P.locate("abc", "zzz") === -1, "locate forgives curly quotes")
const rv = P.reviewEdits({ passage: "x", chapters: [{ file: "a", text: "x" }], currentFile: "a", world: [], characters: [], muted: ["voice", "pacing"], rejected: ["old quote"] })
ok(!rv.system.includes("voice|") && rv.system.includes("continuity|clarity|line|tension") && rv.system.includes("“old quote”"), "review: muted kinds and declined quotes respected")
const rq = P.revise({ kind: "fact", item: { text: "Clara was part of the Flood." }, answer: "No, she was alive during it but never attacked", world: [], characters: [] })
ok(rq.system.includes('{"text"') && rq.user.includes("never attacked") && rq.system.includes('"drop": true'), "revise: fact shape, the answer, and a way to drop")

// ghost text: spacing after punctuation, and a suggestion that comes back after a wrong word is deleted
ok(X.joinGhost("She sat.", "Then rose.") === " Then rose.", "space after a full stop")
ok(X.joinGhost("She sat,", "and waited.") === " and waited.", "space after a comma")
ok(X.joinGhost("She sat. ", " Then rose.") === "Then rose.", "never two spaces")
ok(X.joinGhost("She sat", " down.") === " down." && X.joinGhost("She sa", "t down.") === "t down.", "mid-word and new word untouched")
ok(X.joinGhost('He said, "', "Go.") === "Go." && X.joinGhost('"Go."', "He left.") === " He left.", "opening vs closing quote")
ok(X.joinGhost("It ended…", "...") === "..." && X.joinGhost("Wait.", "\n\nNext") === "\n\nNext", "no space before punctuation or a new paragraph")
const ents = [{ base: "She sat.", raw: " Then she rose." }]
ok(X.visibleGhost(ents, "She sat.").rest === " Then she rose.", "ghost shows")
ok(X.visibleGhost(ents, "She sat. Then").rest === " she rose.", "ghost follows the typing")
ok(X.visibleGhost(ents, "She sat. Thon").rest === "", "ghost hides on a wrong word")
ok(X.visibleGhost(ents, "She sat. Th").rest === "en she rose.", "ghost comes back after deleting the wrong word")
ok(X.visibleGhost([{ base: "a b.", raw: "C d." }, ...ents], "She sat. Then").rest === " she rose.", "an older suggestion still matches")
ok(X.visibleGhost(ents, "She sat. Then she rose.").rest === "", "fully typed: nothing left")

// goals
const pf = X.mergePrefs({ pomo: { work: 50 } })
ok(pf.pomo.work === 50 && pf.pomo.short === 5 && pf.dailyWords === 500, "prefs merge keeps defaults")
const mon = new Date(2026, 10, 16) // a Monday
ok(X.daysLeft("2026-11-22", [1, 2, 3, 4, 5, 6, 0], mon) === 7 && X.daysLeft("2026-11-22", [1, 2, 3, 4, 5], mon) === 5, "writing days left")
ok(X.dailyGoal({ ...pf, dailyMode: "deadline", deadline: "2026-11-20", writingDays: [1, 2, 3, 4, 5] }, { target: 10000, writtenBeforeToday: 5000, from: mon }) === 1000, "deadline spreads what is left")
ok(X.dailyGoal(pf, {}) === 500, "fixed goal")
// pomodoro
const pomo = { work: 25, short: 5, long: 15, every: 4 }
let ph = { phase: "work", done: 0 }
const seq = []
for (let i = 0; i < 8; i++) { ph = X.nextPhase(ph.phase, ph.done, pomo); seq.push(ph.phase) }
ok(seq.join() === "short,work,short,work,short,work,long,work", "long break after four focus blocks")
ok(X.clock(65000) === "1:05" && X.clock(3725000) === "1:02:05" && X.clock(-5) === "0:00", "clock")
// mind map
const tree = X.mindmapTree({ name: "Book", inspire: { summary: "An inspector signs. More.", themes: ["complicity"], assumptions: [{ text: "Hale is tired", answer: "yes" }, { text: "no", answer: "no" }] }, characters: [{ name: "Clara", role: "Inspector", sheet: { arcType: "disillusionment" } }], plot: [{ at: 50, text: "the turn" }, { at: 10, text: "sugg", suggested: true }], world: [{ type: "rule", text: "One face" }], ledger: {}, chapters: [] })
ok(tree.children.map((c) => c.label).join() === "Story,Cast,Arc,World,You agreed", "mind map branches, empty ones left out")
ok(tree.children[1].children[0].children.length === 2 && tree.children[2].children.length === 1 && tree.children[4].children.length === 1, "mind map: cast detail, accepted plot only, yes answers only")
const lay = X.layoutTree(tree)
ok(lay.length === 15 && lay[0].x === 0 && lay.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)), "mind map layout")
const sq = P.inspireSort({ text: "notes", decided: [{ text: "Hale is tired", answer: "no" }] })
ok(sq.system.includes('"assumptions"') && sq.user.includes("FALSE: Hale is tired"), "inspire sort sends decided answers")
const sm = P.inspireSummary({ text: "notes", decided: [{ text: "A", answer: "yes" }] })
ok(sm.system.includes('"themes"') && sm.user.includes("TRUE: A"), "inspire summary")
const ad = P.advice({ chapters: book2, currentFile: "a", world: [], characters: [], previous: ["old tip"] })
ok(ad.tier === "live" && ad.blocks.at(-1).text.includes("old tip") && ad.system.includes("Never write the story"), "advice: fast tier, no prose, no repeats")


// screenplay: Fountain round trip and Final Draft's keys
const els = [
  { type: "scene", text: "INT. KITCHEN - NIGHT" }, { type: "action", text: "Clara stands at the sink." },
  { type: "character", text: "CLARA" }, { type: "paren", text: "quietly" }, { type: "dialogue", text: "You kept it." },
  { type: "character", text: "HALE (O.S.)" }, { type: "dialogue", text: "Of course I did.\nWhy wouldn't I?" },
  { type: "shot", text: "CLOSE ON THE KEY" }, { type: "transition", text: "CUT TO:" },
  { type: "scene", text: "THE ROOF" }, { type: "action", text: "BANG." }, { type: "transition", text: "FADE IN:" },
  { type: "character", text: "McKAY" }, { type: "dialogue", text: "Right." }, { type: "character", text: "NORA" },
]
const ft = SC.serialize(els)
const back = SC.parse(SC.withMark(ft))
const want = els.map((e) => ({ type: e.type, text: ["scene", "character", "transition", "shot"].includes(e.type) ? e.text.toUpperCase() : e.text }))
ok(JSON.stringify(back) === JSON.stringify(want), "fountain round trip, forced marks where needed")
ok(ft.includes("\n.THE ROOF\n") && ft.includes("\nBANG.\n") && ft.includes("> FADE IN:") && ft.includes("\nMCKAY\nRight.") && ft.includes("@NORA") && ft.includes("\nCUT TO:\n") && !ft.includes("@CLARA"), "fountain forces only when ambiguous")
ok(SC.isScript(SC.withMark("x")) && !SC.isScript("# One") && SC.withoutMark(SC.withMark("A\n")) === "A\n", "script marker")
ok(SC.parse("INT. HALL - DAY\n\nBOB\n(beat)\nHi.\n\nShe goes.").map((e) => e.type).join() === "scene,character,paren,dialogue,action", "parses plain Fountain")
ok(SC.parse("EXT. FERRY - NIGHT\n\nJuniper at the rail.\n\n                    SADIE\n          (to the water)\n     You're cold.\n\n                    JUNIPER (V.O.)\n     I thought of asking her.").map((e) => e.type + ":" + e.text).join("|") === "scene:EXT. FERRY - NIGHT|action:Juniper at the rail.|character:SADIE|paren:to the water|dialogue:You're cold.|character:JUNIPER (V.O.)|dialogue:I thought of asking her.", "indented cues and dialogue parse")
ok(SC.looksLikeFountain("INT. A - DAY\n\nBOB\nHi.") && !SC.looksLikeFountain("She said \"hi\".\n\nHe left."), "recognises a screenplay without its marker")
ok(SC.ENTER.character === "dialogue" && SC.ENTER.dialogue === "action" && SC.ENTER.scene === "action" && SC.TAB.action === "character" && SC.TAB.dialogue === "paren", "enter/tab like Final Draft")
let t = "action"; const cyc = []; for (let i = 0; i < 5; i++) { t = SC.EMPTY_TAB[t]; cyc.push(t) }
ok(cyc.join() === "character,transition,scene,shot,action", "tab on an empty element cycles")
ok(TYPES_OK(), "every type has a way back")
function TYPES_OK() { return SC.TYPES.every((x) => SC.EMPTY_SHIFT_TAB[SC.EMPTY_TAB[x]] === x || ["dialogue", "paren"].includes(x)) }
const kn = SC.known(els, ["Simon Hale"])
ok(kn.names[0] === "CLARA" && kn.names.includes("HALE") && kn.names.includes("SIMON HALE") && kn.locations[0] === "KITCHEN", "known names and places")
ok(SC.complete("character", "cl", kn) === "ARA" && SC.complete("scene", "e", kn) === "XT. " && SC.complete("scene", "INT. KI", kn) === "TCHEN - " && SC.complete("scene", "INT. KITCHEN - N", kn) === "IGHT" && SC.complete("transition", "cut", kn) === " TO:" && SC.complete("character", "", kn) === "", "autocomplete")

// screenplay page layout
const sp = F.layoutScript(els)
const l0 = sp[0].lines
ok(l0[0].col === 15 && l0.find((l) => l.text === "CLARA").col === 37 && l0.find((l) => l.text === "(quietly)").col === 31 && l0.find((l) => l.text === "You kept it.").col === 25 && l0.find((l) => l.text === "CUT TO:").col === 75 - 7, "screenplay margins")
const longSpeech = [{ type: "action", text: "x" }, ...Array.from({ length: 24 }, () => ({ type: "action", text: "A line." })), { type: "character", text: "CLARA" }, { type: "dialogue", text: Array(80).fill("word").join(" ") }]
const sp2 = F.layoutScript(longSpeech)
ok(sp2.length === 2 && sp2[0].lines.at(-1).text === "(MORE)" && sp2[1].lines.some((l) => l.text === "CLARA (CONT'D)") && sp2[1].lines[0].text === "2.", "dialogue across a page: (MORE) and (CONT'D), page number")
ok(sp2.every((p) => p.lines.every((l) => l.row >= 3 && l.row < 60)), "rows inside the page")
const bigScript = F.layoutScript(Array.from({ length: 40 }, (_, i) => ({ type: i % 2 ? "action" : "scene", text: i % 2 ? "She waits." : `INT. ROOM ${i} - DAY` })))
ok(bigScript.every((p) => { const last = p.lines.at(-1); return !/^INT\./.test(last.text) }), "a scene heading never ends a page")
ok(F.wrap("aaa bbb ccc", 7).join("|") === "aaa bbb|ccc" && F.wrap("abcdefghij", 4).join("|") === "abcd|efgh|ij", "wrap")

// manuscript and the other writers
const bk = [{ file: "One.md", text: "# One\n\nShe sat. *Hard.*\n\n---\n\nHe left.\n" }, { file: "Two.md", text: SC.withMark(SC.serialize(els.slice(0, 5))) }]
const ms = F.layoutManuscript([bk[0]], { title: "Book", author: "A Writer", words: 4 })
ok(ms.length === 2 && ms[0].lines.some((l) => l.text === "BOOK") && ms[1].lines[0].text === "Writer / BOOK / 1" && ms[1].lines.some((l) => l.text === "     She sat. Hard.") && ms[1].lines.some((l) => l.text === "#") && ms[1].lines.at(-1).text === "END", "manuscript pages")
ok(F.pdfPages([bk[1]], { title: "Book" })[0].lines[0].text === "BOOK" && F.pdfPages(bk, { title: "Book" }).length === 3, "pdf pages for a script, and a mixed book")
const fx = F.toFdx(bk, { title: "Book & Co", author: "" })
ok(fx.includes('<Paragraph Type="Scene Heading"><Text>INT. KITCHEN - NIGHT</Text>') && fx.includes('<Paragraph Type="Parenthetical"><Text>(quietly)</Text>') && fx.includes("BOOK &amp; CO") && fx.includes('<Paragraph Type="Action"><Text>She sat. Hard.</Text>'), "fdx")
const fo = F.toFountain(bk, { title: "Book" })
ok(fo.startsWith("Title: Book\n\n# One\n\nShe sat. Hard.") && fo.includes("INT. KITCHEN - NIGHT") && !fo.includes(SC.MARK), "fountain export")
ok(F.toMarkdown(bk).startsWith("# One\n\nShe sat.") && F.toMarkdown(bk).includes("# Two\n\nINT. KITCHEN") && !F.toMarkdown(bk).includes(SC.MARK), "markdown export")
const tx = F.toText(bk)
ok(tx.startsWith("ONE\n\nShe sat. Hard.\n\n#\n\nHe left.") && tx.includes("               INT. KITCHEN - NIGHT") && tx.includes("                                     CLARA"), "plain text export lays the script out")
ok(F.crc32(new TextEncoder().encode("hello")) === 0x3610a686, "crc32")
const dx = F.toDocx(bk, { title: "Book", author: "A Writer" })
ok(dx[0] === 0x50 && dx[1] === 0x4b, "docx is a zip")
const zdir = mkdtempSync(`${tmpdir()}/atelier-test-`)
writeFileSync(`${zdir}/t.docx`, dx)
const unz = spawnSync("unzip", ["-p", `${zdir}/t.docx`, "word/document.xml"], { encoding: "utf8" })
ok(unz.status === 0 && unz.stdout.includes("She sat. Hard.") && unz.stdout.includes('w:left="3168"'), "docx unzips; character cue at 2.2 inches")

// import
const inch = 72
const at = (x, y, text, size = 12) => ({ x: x * inch, y, text, size })
const scriptPage = [at(1.5, 72, "INT. KITCHEN - NIGHT"), at(1.5, 96, "Clara stands at the sink, and the tap"), at(1.5, 108, "runs."), at(3.7, 132, "CLARA"), at(3.1, 144, "(quietly)"), at(2.5, 156, "You kept it. All this"), at(2.5, 168, "time."), at(6.8, 192, "CUT TO:"), at(1.5, 216, "EXT. ROOF - DAY"), at(3.7, 240, "HALE"), at(2.5, 252, "Yes."), at(3.7, 276, "NORA"), at(2.5, 288, "No.")]
const imp = F.fromImport({ kind: "pdf", name: "Draft", pages: [[at(7, 36, "1."), ...scriptPage]] })
ok(imp.length === 1 && SC.isScript(imp[0].text), "a screenplay PDF becomes a script chapter")
ok(JSON.stringify(SC.parse(imp[0].text).slice(0, 6)) === JSON.stringify([{ type: "scene", text: "INT. KITCHEN - NIGHT" }, { type: "action", text: "Clara stands at the sink, and the tap runs." }, { type: "character", text: "CLARA" }, { type: "paren", text: "quietly" }, { type: "dialogue", text: "You kept it. All this time." }, { type: "transition", text: "CUT TO:" }]), "screenplay PDF elements")
const p1 = [at(1, 36, "Header"), at(1, 72, "CHAPTER ONE", 18), at(1.5, 110, "The rain kept on. At six the street"), at(1, 124, "began to fill again, win-"), at(1, 138, "dow by window."), at(1.5, 152, "The key was in her coat."), at(4, 800, "1")]
const p2 = [at(1, 36, "Header"), at(1, 72, "and she did not take it out."), at(1, 110, "Chapter Two"), at(1.5, 140, "Morning."), at(4, 800, "2")]
const pages4 = [p1, p2, [at(1, 36, "Header"), at(1.5, 72, "More."), at(4, 800, "3")], [at(1, 36, "Header"), at(1.5, 72, "End."), at(4, 800, "4")]]
const pr = F.fromImport({ kind: "pdf", name: "Novel", pages: pages4 })
ok(pr.length === 2 && pr[0].title === "CHAPTER ONE" && pr[0].text === "# CHAPTER ONE\n\nThe rain kept on. At six the street began to fill again, window by window.\n\nThe key was in her coat. and she did not take it out.\n" && pr[1].text.includes("Morning.\n\nMore.\n\nEnd.") && !pr[1].text.includes("Header"), "prose PDF: unwrapped paragraphs, chapters, no running heads or page numbers")
const fd = F.fromImport({ kind: "fdx", name: "S", paras: [{ type: "Scene Heading", text: "INT. A - DAY" }, { type: "Character", text: "BOB" }, { type: "Parenthetical", text: "(beat)" }, { type: "Dialogue", text: "Hi." }] })
ok(SC.parse(fd[0].text).map((e) => e.type + ":" + e.text).join("|") === "scene:INT. A - DAY|character:BOB|paren:beat|dialogue:Hi.", "fdx import")
ok(F.fromImport({ kind: "text", name: "T", text: "Chapter 1\n\nOne line\nwrapped.\n\nTwo.\n\nChapter 2\n\nThree." }).map((c) => c.text).join("|") === "# Chapter 1\n\nOne line wrapped.\n\nTwo.\n|# Chapter 2\n\nThree.\n", "text import")
ok(SC.isScript(F.fromImport({ kind: "text", ext: "fountain", name: "F", text: "Title: X\n\nINT. A - DAY\n\nBOB\nHi." })[0].text), "fountain import")
ok(F.fromImport({ kind: "docx", name: "W", paras: [{ x: 0, size: 20, text: "Prologue" }, { x: 0, size: 12, text: "First." }, { x: 0, size: 12, text: "Second." }] })[0].text === "# Prologue\n\nFirst.\n\nSecond.\n", "word import")
ok(F.chapterFiles([{ title: "A/B: c" }, { title: "a/b: C" }, { title: "" }, { title: ".hidden" }]).map((c) => c.file).join("|") === "A B c.md|a b C 2.md|Chapter 3.md|hidden.md", "safe chapter names")

console.log(`web tests: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
