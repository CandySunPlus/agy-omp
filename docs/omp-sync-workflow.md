# OMP & Tern TSP Parity Sync Workflow

[docs/omp-parity.json](omp-parity.json) is the single source of truth for upstream baselines, watchlists, module mappings, Antigravity deviations, and triaged skips.

## Steps

1. **Collect drift report**
   Run `bun run parity:check` (pass `--omp-dir` / `--tern-sdk-dir` when local checkouts are provided, or `--no-fetch` offline; see `bun run scripts/omp-parity.ts --help`). When `missingPaths` appear, locate the moved upstream paths, update `docs/omp-parity.json`, and re-run `parity:check`.
   - **Done when**: the report resolves active upstream SHAs with zero missing watch or scan paths — or stop and report `UP_TO_DATE` if zero untriaged commits, zero asset drift, and zero `tern.d.luau` drift remain.

2. **Exhaustive triage**
   Read `moduleMap`, `deviations`, `ignoredRoles`, and `ignoredKinds` in `docs/omp-parity.json`. Inspect every untriaged commit diff (`git -C <repoDir> show <sha> -- <watchPaths>`), plus every surfaced `omp.*` role, TSP node `k`, `chatPart`, `composerPart`, `feature`, and `tern.d.luau` diff. Assign every item to exactly one bucket:
   - `sync` — direct visual, role, prop, or protocol parity compatible with Antigravity ACP.
   - `adapt` — useful UI or protocol change requiring ACP mapping or coexistence with `deviations`.
   - `skip` — `omp`-runtime-only behavior, unavailable over ACP, or superseded by a recorded deviation.
   - `investigate` — upstream source leaves node tree, prop shapes, or Tern host rendering ambiguous; resolve via [docs/omp-wire-capture.md](omp-wire-capture.md) before leaving this step.
   - **Done when**: every surfaced commit and drift item is classified as `sync`, `adapt`, or `skip` with target local file(s) and a one-line rationale, and zero `investigate` items remain.

3. **Scope gate**
   Present the grouped triage table (`sync`, `adapt`, `skip`) noting any UX, shortcut, or deviation impact. Wait for user confirmation when any `adapt` item changes UX, shortcuts, or Antigravity-specific features; proceed directly when the user requested autonomous execution or every approved item is additive mechanical parity.
   - **Done when**: the change set for implementation is fixed.

4. **Implement**
   Apply every approved `sync` and `adapt` item in dependency order across `src/tsp/*`, `src/ui/*`, `src/app.ts` (plus shared `src/acp/*` and `src/acp-proxy.ts` when applicable), and `tests/ui-builders.test.ts` / `tests/prefs.test.ts` / `tests/tsp-*.test.ts`.
   - **Done when**: every approved item is implemented with updated unit assertions and obeys all Rules below.

5. **Verify**
   Run `bun test tests/ui-builders.test.ts tests/prefs.test.ts tests/tsp-differ.test.ts tests/tsp-parser.test.ts tests/omp-parity.test.ts`, run any suite tests covering edited ACP or command modules, and run `bun run parity:check --no-fetch` to confirm the updated local inventory absorbs the synced roles and kinds.
   - **Done when**: all targeted tests pass and local inventory matches every implemented symbol.

6. **Advance baseline**
   Run `bun run parity:update` (with `--from-cache` or explicit SHAs, plus `--skip`, `--ignore-role`, `--ignore-kind`, and `--refresh-tern-luau` as needed) and record any new `deviations` in `docs/omp-parity.json`.
   - **Done when**: `bun run parity:check --no-fetch` reports zero untriaged commits and zero unhandled drift.

## Rules

- **Graceful degradation**: Gate newly adopted TSP node kinds behind `this.tsp.hasKind("<kind>")` and capabilities behind `this.tsp.hasFeature("<feature>")`, keeping fallbacks for older Tern builds.
- **Native contract first**: Achieve visual parity through Tern's `omp.*` roles, `chatPart`, and `composerPart` props before adding custom rules to `AGY_OMP_SURFACE_CSS` in `src/app.ts`.
- **Deviation preservation**: Keep every Antigravity feature listed under `deviations` in `docs/omp-parity.json` intact unless the user explicitly approves altering it.
- **Shared ACP boundary**: Place protocol-level features (skills, `configOptions`, modes, quota) in `src/acp/*` or `src/commands/*` so `src/acp-proxy.ts` shares them with `agy-omp`.
- **Read-only user checkouts**: Inspect user-provided `--omp-dir` and `--tern-sdk-dir` paths strictly with read-only git commands (`git log`, `git show`, `git diff`); leave their working trees and branches untouched.

## Disclosed Reference

- **Wire-level inspection**: Reach [docs/omp-wire-capture.md](omp-wire-capture.md) only when Step 2 flags an `investigate` item whose node structure, props, or `tern acp` host behavior remains ambiguous from source inspection.
