# AGENTS.md

## AnyHarness Primary Entrypoint (Progressive Disclosure)

This workspace develops **AnyHarness** (mobile-first multi-CLI agent workbench + Windows minimal host) on top of HAPI in a **local-only Git repository** (no GitHub/remote push; `anyharness/v0.4.0` marks the released & archived v0.4.0 baseline; `archive/v0.3.0-pi` preserves the prior Pi snapshot; `base/hapi-upstream` marks the upstream fork point).

- **Docs Index & 3-Round Trigger Protocol**: Start at [docs/anyharness/README.md](docs/anyharness/README.md) and [docs/anyharness/ROADMAP.md](docs/anyharness/ROADMAP.md). `v0.7.0` (Stages 0–3), `v0.6.0` (Stages 0–2), `v0.5.0`, and `v0.4.0` are archived read-only under `docs/anyharness/versions/`. Upcoming Rounds 2 & 3 are **`Ready` for direct voice/phrase trigger** (unified Windows + Android packaging runs once at the end of Round 3 `v0.9.0`; no build/release in Round 1/2):
  - **「开始第一轮」** → Completed & archived in [docs/anyharness/versions/v0.7.0/EXECUTION.md](docs/anyharness/versions/v0.7.0/EXECUTION.md) (foundation decoupling, orphan cleanup, 4-tier observability, scratch-chat).
  - **「开始第二轮」** → Verify `v0.7.0` handoff status, then execute [docs/anyharness/versions/v0.8.0/EXECUTION.md](docs/anyharness/versions/v0.8.0/EXECUTION.md) (CLI capability single-source & SSE speed, Codex portable Diff, atomic file transfer & progress) starting from its first non-`Done` Stage immediately.
  - **「开始第三轮」** → Verify `v0.8.0` handoff status, then execute [docs/anyharness/versions/v0.9.0/EXECUTION.md](docs/anyharness/versions/v0.9.0/EXECUTION.md) (smart on-demand keep-alive & configurable gentle notifications, deep search & UX polish, plus final unified Windows + Android build & delivery) starting from its first non-`Done` Stage immediately.
- **Implementation First Standard**: For any active version, always start at that version's `EXECUTION.md` and inspect **only** the currently active `Stage`.
- **Slice-Only Reading**: Load only the `#anchor` slices of that version's `PRD.md` and `DESIGN.md` listed in the active stage (always including Technical Red Lines `#rl-all`). Do not preload other stages or archived version specs.
- **Stage Exit Gate & Memory Pruning**: Complete the active stage's Exit Gate checks, record the Handoff Snapshot in `EXECUTION.md`, and archive the version's `PRD.md` / `DESIGN.md` / `EXECUTION.md` as read-only upon sign-off.
- **User-Facing Steps Language**: Always write user-facing live step checklists (`update_steps`) and status focus labels (`update_focus`) in concise Chinese.
- **Post-Round Delivery Routine**: After completing each build/release round, automatically sync the newly packaged Windows desktop app into `D:\Tools\AnyHarnessDesktop` (refreshing the Desktop shortcut `C:\Users\11476\Desktop\AnyHarness.lnk` with Medium integrity), clean up redundant intermediate byproducts (`desktop/.runtime/`, `desktop/dist/`, `cli/dist-exe/`, `.blockmap`, stale temp builds), and surface the clickable Android APK path directly in the response.

HAPI is a local-first headless platform for running coding agents with remote control via native mobile clients.
CLI wraps agents → headless hub (Socket.IO) → Windows desktop manager + Android native client (REST + SSE).

## Task boundaries

- Complete the requested deliverable and relevant verification; do not stop at the first implementation unless the user requested a review checkpoint.
- Fix causes within the task's scope. Report unrelated problems rather than turning them into refactors or additional features.
- Make reasonable, reversible choices and continue. Ask when missing information materially affects correctness, an action needs additional authorization, or progress requires overwriting someone else's changes. Continue unaffected work.
- Preserve existing user/agent changes. Editing or generating files does not imply permission to commit, push, or release.
- Keep communication concise and clear; report results, checks performed, and remaining limitations.

## Find context when needed

Start with the task's files; read only relevant sections of these references, not a fixed sequence of READMEs.

| Task area | Entry points |
|-----------|--------------|
| AnyHarness specs, stages, desktop host | [Docs Index](docs/anyharness/README.md), [ROADMAP](docs/anyharness/ROADMAP.md), [PRODUCT](docs/anyharness/PRODUCT.md), [desktop/README.md](desktop/README.md) |
| Agent wrappers, CLI commands, runner | [cli/README.md](cli/README.md); for bootstrap/handoff changes, [session lifecycle invariants](cli/README.md#session-lifecycle-invariants) |
| Hub APIs, auth, sync, notifications | [hub/README.md](hub/README.md) |
| Shared wire types, validation, golden fixtures | `shared/src/types.ts`, `schemas.ts`, `socket.ts`, `modes.ts`, `shared/fixtures/` |
| Android native client & conformance | [Android](android/README.md) |

## Repository conventions

- Bun workspaces: `cli`, `shared`, `hub`, `desktop` (`web/` has been permanently removed in `v0.6.0`). Run workspace scripts from the root; package-scoped commands may use `bun run --cwd <package> ...` or that package's directory. Android uses Gradle (`cd android && .\gradlew.bat ...`).
- TypeScript strict; keep code typed. Prefer 4-space indentation. `@/*` resolves to a package's `src/*`.
- Shared protocol is `@hapi/protocol`; runtime schemas live in `shared/src/schemas.ts` (Zod).
- No backward compatibility required for formats changed by the task; do not add compatibility layers or change unrelated formats.

## Cross-component invariants

- CLI↔hub uses Socket.IO `/cli` with the CLI access token. Native clients use REST + SSE. Preserve namespace isolation (`CLI_API_TOKEN:<namespace>`).
- Metadata/state updates are versioned; preserve stale-update rejection. Permission controls use per-flavor catalogs in `shared/src/modes.ts`, further constrained by session capabilities.
- `shared/fixtures/**` holds read-only static golden fixtures for Android `:core:protocol` and `:core:data` conformance tests. Never hand-edit or delete them without updating conformance suites.

## Verification and completion

Choose checks by the change's impact, not by the number of workflow steps:

| Change | Verification |
|--------|--------------|
| Documentation only | Check edited content, local links, and diff; no code test suite. |
| Package-local code | Relevant tests and the package's typecheck where available; add regression coverage when needed. |
| Shared contracts, dependencies, broad cross-package behavior | Relevant `tsc --noEmit` + `bun test` suites plus affected Android conformance tests. |
| Native code | Relevant checks from [android/README.md](android/README.md) using available toolchains. |

- Windows toolchain tips: run `bun node_modules/.bun/typescript@5.6.3/node_modules/typescript/bin/tsc --noEmit -p <pkg>/tsconfig.json` for `cli`/`hub`; `bun test desktop/src/config.test.cjs desktop/src/network.test.cjs` for desktop; `node desktop/scripts/dev.cjs --hidden-test` for Electron smoke tests.
- Within existing permissions, run and retry relevant local checks without asking at each step. Fix failures caused by the task; report unrelated failures. If tools or permissions are unavailable, complete other work and state what remains unverified; do not bootstrap native toolchains unless required.
- Reuse passing checks when code, dependencies, and environment are unchanged; commit transitions alone do not require reruns.
- Review this task's changes for correctness, security, and regressions using local `git diff` / `git diff --cached` before committing.
