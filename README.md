# Atelier

A writing studio for macOS, for novels and screenplays, with Claude as a co-writer that proposes and never decides.

You write; Atelier follows. Finish a sentence and the next one appears in grey, shaped by what you just wrote. Keep it word by word, sentence by sentence, or ignore it. Everything the AI infers about your book (a fact, a taste rule, a story direction) is offered as a card you accept or reject. Nothing changes your book until you say so.

## What it does

- **Live suggestions.** Ghost text after each sentence on a fast model. ⌥→ takes a word, Tab a sentence, ⌘↵ all of it, Esc dismisses. *Write a passage* (⌘⇧↵) writes a longer take on the model you choose.
- **World and cast.** Rules, facts, clues and "toward" notes for the world; a card and a full sheet for each character (ages, arc, voice, secrets). All of it steers the writing.
- **Form and pacing.** Pick a form (flash fiction to novel, or a feature script) and a structure. Atelier knows where you are in the book, which beat is due next, and which clues are ready to pay off.
- **Memory.** Chapter summaries, proposed facts you accept or reject, a style profile learned from how you edit the AI's drafts, and a clue audit.
- **Branches.** Story directions as cards you swipe: steer, no, or later.
- **Review.** Suggested edits on your own text: small fixes inline, craft notes in the margin, your voice left alone.
- **Inspire, mind map and arc.** Think out loud and get your assumptions back sorted; see the whole book as a map or as a curve.
- **Screenplays.** A screenplay mode with industry-standard element keys and page layout.
- **Import and export.** Import PDF, Word, Final Draft (.fdx), Fountain, Markdown and text. Export PDF, Word, Final Draft, Fountain, Markdown and text.
- **Goals and timer.** Daily word goals (fixed, or worked out from a deadline), streaks, and a Pomodoro timer.

## Requirements

- macOS 14 or later on Apple silicon
- The Xcode Command Line Tools (`xcode-select --install`)
- [Bun](https://bun.sh), for the web tests in the build
- An Anthropic API key, from [console.anthropic.com](https://console.anthropic.com)

## Build and run

```bash
./build.sh
```

```bash
open Atelier.app
```

`build.sh` compiles the app, runs the native self-test and the web tests, and assembles an ad-hoc signed `Atelier.app`. On first launch, paste your API key in Settings.

To work on the interface in a browser, serve `web/` (for example `python3 -m http.server 4173 --directory web`). Outside the app the interface runs on mock data and makes no API calls.

## How your writing is stored

- A book is a plain folder of Markdown chapters. You can open it in any editor.
- Atelier keeps its own notes (world, cast, memory) in a hidden `.atelier/` folder inside the book.
- Before a chapter is first overwritten in a session, the original is copied to `.atelier/backups/`.
- Imported files are never modified. Imports become new books in `~/Documents/Atelier/`.

## Privacy

- Atelier has no servers, accounts, analytics or telemetry.
- Your API key is stored in the macOS Keychain. The writing interface never receives it, only a short fingerprint.
- When you use an AI feature, the text it needs (your chapters, notes and cast) is sent directly from your Mac to the Anthropic API under your own key. Anthropic's [commercial terms](https://www.anthropic.com/legal/commercial-terms) and [privacy policy](https://www.anthropic.com/legal/privacy) apply to that data.
- API usage is billed to your Anthropic account.

## Tests

```bash
swift build -c release && .build/release/Atelier --selftest
```

```bash
bun tools/test.js
```

## Project layout

| Path | What it is |
|---|---|
| `Sources/Atelier/` | The native shell: window, Keychain, book files, imports, and the API client |
| `web/` | The interface (plain ES modules, no build step) |
| `web/js/prompts.js` | Every prompt sent to the model |
| `tools/test.js` | Web tests |
| `build.sh` | Build, test and package |

## Disclaimer

Atelier is an independent project. It is not affiliated with, endorsed by or sponsored by Anthropic. Claude is a trademark of Anthropic. Final Draft is a trademark of its owner; Atelier only reads and writes its file format. AI suggestions can be wrong, and what you publish is your responsibility.

## License

[MIT](LICENSE)
