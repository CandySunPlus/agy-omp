# TSP Wire Capture & Structural Diff Reference

Use this procedure only when Step 2 of [docs/omp-sync-workflow.md](omp-sync-workflow.md) flags an `investigate` item whose node hierarchy, prop names, or `tern acp` host behavior cannot be settled from source alone.

## 1. Capture Raw TSP Frames Inside Tern

Run the target client (`omp`, `tern acp`, or `agy-omp`) under a PTY recorder inside an active Tern pane so `TERM_PROGRAM=tern` and TSP `hello` negotiation execute normally:

```sh
script -q -f /tmp/tsp-capture.raw -c "omp"
# In a separate run:
script -q -f /tmp/agy-capture.raw -c "bun run src/index.ts"
```

Exercise the canonical scenarios relevant to the `investigate` item:
- Cold-start welcome card (`main.e0`)
- Prompt, live/folded thinking, bash/edit/read tool cards, and inline vs modal permission
- Caret completion (`/`, `@`, `--`) and modals (`/model`, `/sessions`, `/config`)

## 2. Extract TSP APC Frames

Extract `ESC _ tsp;<verb>;<json> ESC \` (and Windows `ESC ] 877;tsp;<verb>;<json>`) payloads from the raw capture:

```sh
bun -e '
import { readFileSync } from "node:fs";
const raw = readFileSync(process.argv[1], "utf8");
for (const m of raw.matchAll(/\x1b_tsp;([a-z]);(?:[A-Za-z0-9_-]+=[^\s;]+;)*([^\x1b\x07]+)(?:\x1b\\|\x07)/g)) {
  console.log(m[1], m[2]);
}
' /tmp/tsp-capture.raw > /tmp/tsp-frames.log
```

If frames are chunked (`c=...;m=1;`), concatenate chunks sharing the same `c` id before `JSON.parse`.

## 3. Normalize and Compare Surface Trees

Compare `o` (surface open options: `mode`, `role`, `chat`, `font`, `closable`) and reconstructed `main` / `dock` / `layer` trees from `f` ops (`add`, `set`, `del`, `move`) by stripping volatile fields:
- Strip timestamps (`at`, `age`, `took`), session IDs, and message/markdown bodies.
- Retain node `id` patterns, `k`, `p.role`, `p.chatPart`, `p.composerPart`, `p` property keys, and parent-child nesting.
- Diff the normalized shapes against `buildMainRegion`, `buildDockRegion`, and `buildLayerRegion` in `src/ui/*`, then delete temporary `/tmp/tsp-*` files when finished.
