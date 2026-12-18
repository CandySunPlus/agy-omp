# Repository Notes

- **Git & Branching Workflow**:
  - This repository (`CandySunPlus/agy-omp`) is maintained independently and decoupled from `LinhDangDev/agy-omp`. Do not pull from or re-add the old `upstream` remote.
  - **Development (`dev`)**: Base all day-to-day development (features, fixes, refactors, docs, parity syncs) on `dev` and merge into `dev`.
  - **Releases (`main`)**: `main` is strictly the release branch. Do not commit development work directly to `main`; update `main` only from `dev` when releasing.
- **OMP / Tern TSP parity**: Follow [docs/omp-sync-workflow.md](docs/omp-sync-workflow.md) when tracking or syncing TSP UI, protocol, or `tern.d.luau` drift against `oh-my-pi` or `tern-sdk`.
