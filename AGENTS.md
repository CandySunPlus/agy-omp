# Repository Notes

- **Worktree development**: Develop in an isolated git worktree under `.worktrees/<name>` branched from `dev` (`git worktree add .worktrees/<name> -b <branch> dev`), keeping the root checkout clean on `dev`. Run edits, tests, and commits inside that worktree; once verified and merged into `dev`, remove the worktree and delete the merged branch.
- **Releases (`main`)**: `main` is strictly the release branch; update it only by merging `dev` when cutting a release.
