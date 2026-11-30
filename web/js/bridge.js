// Talks to the Swift side. In a plain browser (design preview) a small mock stands in.

const native = window.webkit?.messageHandlers?.atelier
const streams = new Map()

window.atelierStream = (id, chunk, error) => {
  const s = streams.get(id)
  if (!s) return
  if (chunk != null) s.push(chunk)
  else s.end(error)
}

export async function call(action, payload = {}) {
  if (native) return native.postMessage({ action, payload })
  return mock(action, payload)
}

let counter = 0

/** Streams a model reply. `onChunk(text)` per piece; resolves with the whole text. Call `.cancel()` to stop. */
export function generate(request, onChunk = () => {}) {
  const id = `g${++counter}`
  let full = ""
  let cancelled = false
  const promise = new Promise((resolve, reject) => {
    streams.set(id, {
      push: (c) => { if (!cancelled) { full += c; onChunk(c, full) } },
      end: (error) => { streams.delete(id); error ? reject(new Error(error)) : resolve(full) },
    })
  })
  call("generate", { id, ...request }).catch((e) => window.atelierStream(id, null, e.message))
  promise.cancel = () => { cancelled = true; call("cancel", { id }); window.atelierStream(id, null) }
  return promise
}

/* ---------------------------------------------------------------- mock */

const MOCK_TEXT = `The rain kept on. At six the lights in the building opposite came on again, window by window, and she counted them, and lost count in the same place. The key was still in her coat.`

async function mock(action, p) {
  if (action === "keyStatus") return { hasKey: false, fingerprint: null, model: "mock" }
  if (action === "shelf") return [
    { path: "/mock/one", name: "Salt Year", chapters: 2, words: 4875, modified: Date.now(), current: true, state: localStorage.getItem("atelier-mock-state") },
    { path: "/mock/two", name: "Second book", chapters: 0, words: 0, modified: Date.now() - 864e5 },
    { path: "/mock/gone", name: "Moved folder", missing: true },
  ]
  if (action === "removeFromShelf") return true
  if (action === "prefs") return localStorage.getItem("atelier-mock-prefs")
  if (action === "savePrefs") { localStorage.setItem("atelier-mock-prefs", p.json); return true }
  if (action === "lastBook" || action === "openBook" || action === "loadBook") {
    const res = await fetch("./sample/sample.md").catch(() => null)
    const text = res?.ok ? await res.text() : "It was a dark and stormy night."
    return { name: "Sample book", chapters: [{ file: "One.md", text }], state: localStorage.getItem("atelier-mock-state") }
  }
  if (action === "importFile") return { kind: "fdx", name: "Mock script", paras: [{ type: "Scene Heading", text: "INT. STATION - NIGHT" }, { type: "Action", text: "Clara at her desk. One lamp." }, { type: "Character", text: "HALE" }, { type: "Parenthetical", text: "(from the door)" }, { type: "Dialogue", text: "Go home, Clara." }] }
  if (action === "newBook") return { name: p.name, path: "/mock/new", chapters: p.chapters, state: p.state ?? null }
  if (action === "exportFile") { console.log("export", p.ext, p.pages ? `${p.pages.length} pages` : (p.text ?? p.base64 ?? "").length); return `/mock/${p.name}.${p.ext}` }
  if (action === "saveState") { localStorage.setItem("atelier-mock-state", p.json); return true }
  if (action === "generate") {
    const ids = [...String(p.user ?? "").matchAll(/\[([a-z0-9]{5,})\]/g)].map((m) => m[1])
    const card = (hook, axis, pr) => ({ hook, axis, probability: pr, move: "Clara opens the letter instead of burning it.", consequence: "Closes the clean signature; opens prosecution.", cost: "The Thursday signature now needs a reason.", reader_effect: "The reader suspects the key matters more than the letter.", touches: [{ ref: ids[0], effect: "echo" }] })
    const reply = p.system.includes('"assumptions"') ? '{"assumptions":[{"text":"Clara already knows the portrait is evidence.","area":"character"},{"text":"The book covers only the week before she signs.","area":"plot"},{"text":"Hale is not the villain.","area":"character"}]}'
      : p.system.includes('"themes"') ? JSON.stringify({ summary: "## The story in a breath\nAn inspector signs off on a face she already knows.\n\n## What it's really about\n- Looking away\n- Complicity", themes: ["complicity", "looking"], open: ["Does she sign?"] })
      : p.system.includes("beside an author") ? "Clara hasn't touched the key in two scenes: let her hand find it before Hale speaks."
      : p.system.includes("answered or corrected") ? (p.system.includes('"hook"') ? '{"hook":"What if the 04:12 login is Nora\'s, not Clara\'s?","move":"Nora was in the archive that night.","consequence":"Opens Nora as a witness.","cost":"Nora\'s boredom becomes a cover.","reader_effect":"The reader suspects Nora."}' : p.system.includes('"quote"') ? '{"kind":"note","quote":"x","reason":"Kept as is: the author wants the long look."}' : '{"text":"Clara lived through the Flood without being targeted; she joined the Records Office as it began, so she is part of it in that sense."}')
      : p.system.includes('"suggestions"') ? '{"suggestions":[{"kind":"fix","category":"continuity","quote":"He did not ask her to sit.","replacement":"He did not ask her to sit down.","reason":"Matches how Hale is written elsewhere."},{"kind":"note","category":"pacing","quote":"She looked at the number on the screen for a long time.","reason":"At 2% a long held beat this early slows the hook."},{"kind":"note","category":"voice","quote":"nonexistent quote","reason":"should be dropped: not in text"}]}'
      : p.system.includes("Rewrite ONLY the quoted span") ? "She looked at the number on the screen. A long time."
      : p.system.includes('"cards"') ? JSON.stringify({ cards: [card("What if the 04:12 timestamp is Clara's own login?", "reversal-of-reading", 0.1), card("Hale already knows about locker 12.", "character-turn", 0.3), card("The painting leaves the city a day early.", "structure", 0.4), card("Nora finds the key.", "reveal", 0.8), card("x", "withhold", 0.9), card("y", "world-rule", 0.95)] })
      : p.system.includes('"facts"') ? '{"facts":[{"about":"Clara","fact":"Clara keeps the key in her left coat pocket."},{"about":"Nora","fact":"Nora is from Porto."}]}'
      : p.system.includes('"summary"') ? '{"summary":"Clara goes to work, says nothing to Hale about the letter, and finds locker 12 with a timestamp that should not exist.","threads":["What is the brass key?"],"promises":["Field 14"]}'
      : p.system.includes("STORY DIGEST") ? "## Now\nClara has found locker 12.\n## Heading toward\nThe Descent."
      : p.system.includes("style profile") ? "Never explain a feeling the image already carries. [3]\nDo keep sentences short and concrete. [2]"
      : p.system.includes("ONE short instruction") ? "Cut sentences that explain a feeling already shown."
      : p.system.includes('"items"') ? '{"items":[{"id":"x","kind":"no-echo","note":"The key has not surfaced since chapter two."}]}'
      : p.system.includes("one word") ? "rule"
      : p.system.includes('"conflicts"') ? '{"conflicts":[],"moved":[]}'
      : p.system.includes('"characters"') ? '{"characters":[{"name":"Clara Lind","role":"Inspector, the eye that will not look away"},{"name":"Nora Field","role":"Inspector, bored, loyal, watching"},{"name":"Simon Hale","role":"Her chief, keeps paper"}]}'
      : p.system.includes('"read"') ? '{"role":"Inspector at the station","read":"She notices everything and says almost nothing. The text keeps her watching, never watched, and that is starting to crack.","wants":"To close the case and have it be true.","hides":"That she already knows who wrote the letter.","voice":"Clipped, exact, tender only by accident."}'
      : MOCK_TEXT
    ;(async () => {
      for (const t of reply.match(/\s*\S+/g)) {
        await new Promise((r) => setTimeout(r, 25))
        window.atelierStream(p.id, t)
      }
      window.atelierStream(p.id, null)
    })()
    return true
  }
  return true
}
