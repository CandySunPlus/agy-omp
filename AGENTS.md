# Repository Notes

- **Worktree development**: Develop in an isolated git worktree under `.worktrees/<name>` branched from `dev` (`git worktree add .worktrees/<name> -b <branch> dev`), keeping the root checkout clean on `dev`. Run edits, tests, and commits inside that worktree; once verified and merged into `dev`, remove the worktree and delete the merged branch.
- **Releases (`main`)**: `main` is strictly the release branch; update it only by merging `dev` when cutting a release.

## Architecture & Design

Apply every rule below when designing, planning, or changing features, modules, or APIs:

- **First principles**: Derive the design from the core problem, its invariants, and the minimal data flow before reaching for any pattern or precedent.
- **Earn every abstraction**: Solve today's requirement for concrete callers. Add a layer, interface, or option only when multiple real call sites share it or a real boundary (I/O, package, or trust) requires isolation.
- **Clear, direct architecture**: Give each responsibility one owner and each shared contract one source of truth. Favor shallow call stacks and deep modules with narrow interfaces so execution reads straight through.
- **Subtract to simplify**: Reshape or delete obsolete paths when requirements shift; retain backward compatibility only for an explicit external contract.
- **Deletion test**: Before finishing, audit every new file, layer, branch, and option — keep only what breaks a concrete requirement if removed.
