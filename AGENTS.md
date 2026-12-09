# AGENTS.md

## AnyHarness Primary Entrypoint (Progressive Disclosure)

This workspace develops **AnyHarness** (mobile-first multi-CLI agent workbench + Windows minimal host) on top of HAPI in a **local-only Git repository** (no GitHub/remote push; `anyharness/v0.4.0` marks the released & archived v0.4.0 baseline; `archive/v0.3.0-pi` preserves the prior Pi snapshot; `base/hapi-upstream` marks the upstream fork point).

- **Docs Index & Trigger Protocol**: Start at [docs/anyharness/README.md](docs/anyharness/README.md) and [docs/anyharness/ROADMAP.md](docs/anyharness/ROADMAP.md).
  - **Active Planned Version**: **「开始 v0.16.0」** ([EXECUTION.md](docs/anyharness/versions/v0.16.0/EXECUTION.md) — whole-project remediation across `shared`/`hub`/`cli`/`desktop`/`android`: Stage 0 scaffold & `verify-repo`, Stage 1 P0 security & protocol invariants, Stage 2A–2D stability/concurrency/memory/perf fixes, Stage 3 15k-LOC dead-code subtraction & contract unification, Stage 4 green 5-package test suite, Stage 5 monolith refactor & R8, Stage 6 `deliver-local` / `no-prose` / `verify-anyharness` & `v0.16.0` local release).
  - **Latest Delivered & Archived Version**: **`v0.15.1`** ([AUDIT_AND_FIX_REPORT.md](docs/anyharness/versions/v0.15.1/AUDIT_AND_FIX_REPORT.md) — 25-item full-stack audit closure across Android 15 FGS crash immunity, Dynamic Island auto-follow, queue state machine, AGY CDP bridge draft/multiline/image/3-tier permission sync, Hub local scan & `?force=true` delete, normalized usage/Codex quota windows/DSH 7d spend, 1440px inline image previewer, and Claude Editorial UI polish; delivered for Windows + Android `versionCode = 16`).
  - **Archived Versions** (`v0.4.0`–`v0.15.1` under `docs/anyharness/versions/`): **`v0.15.1`** ([AUDIT_AND_FIX_REPORT.md](docs/anyharness/versions/v0.15.1/AUDIT_AND_FIX_REPORT.md)), **「开始 v0.14.0」** ([EXECUTION.md](docs/anyharness/versions/v0.14.0/EXECUTION.md)), **「开始 v0.13.0」** ([EXECUTION.md](docs/anyharness/versions/v0.13.0/EXECUTION.md)), **「开始 v0.12.0」**, **「开始 v0.11.0」**, plus delivered `v0.10.0` and historical **「开始第一轮」**–**「开始第三轮」** (`v0.7.0`–`v0.9.0`).
- **Implementation First Standard**: For any active version, always start at that version's `EXECUTION.md` and inspect **only** the currently active `Stage`.
- **Slice-Only Reading**: Load only the `#anchor` slices of that version's `PRD.md` and `DESIGN.md` listed in the active stage (always including Technical Red Lines `#rl-all`). Do not preload other stages or archived version specs.
- **Stage Exit Gate & Memory Pruning**: Complete the active stage's Exit Gate checks, record the Handoff Snapshot in `EXECUTION.md`, and archive the version's `PRD.md` / `DESIGN.md` / `EXECUTION.md` as read-only upon sign-off.
- **User-Facing Steps Language**: Always write user-facing live step checklists (`update_steps`) and status focus labels (`update_focus`) in concise Chinese.
- **Post-Round Delivery Routine (Mandatory After Every Build/Release)**: After completing each build/release round, ALWAYS execute all steps automatically without waiting to be reminded:
  1. Sync the newly packaged Windows desktop app into `D:\Tools\AnyHarnessDesktop` and replace/refresh the Desktop shortcut `C:\Users\11476\Desktop\AnyHarness.lnk` (Medium integrity, pointing to `D:\Tools\AnyHarnessDesktop\AnyHarness.exe`).
  2. Clean up all redundant intermediate byproducts (`desktop/.runtime/`, `desktop/dist/`, `cli/dist-exe/`, `.blockmap`, stale `%TEMP%\AnyHarness-desktop-package` builds, and any temporary smoke-test data).
  3. Review `git status` / `git diff --stat` and create a clean **local-only `git commit`** on `main` (never `git push`).
  4. Prominently surface the clickable Android APK path ([app-debug.apk](android/app/build/outputs/apk/debug/app-debug.apk) + note that it is also embedded in `D:\Tools\AnyHarnessDesktop\resources\updates\android.apk` for in-app LAN/HTTPS OTA) in the final response.

HAPI is a local-first headless platform for running coding agents with remote control via native mobile clients.
CLI wraps agents → headless hub (Socket.IO) → Windows desktop manager + Android native client (REST + SSE).

## Task boundaries

- Complete the requested deliverable and relevant verification; do not stop at the first implementation unless the user requested a review checkpoint.
- Fix causes within the task's scope. Report unrelated problems rather than turning them into refactors or additional features.
- Make reasonable, reversible choices and continue. Ask when missing information materially affects correctness, an action needs additional authorization, or progress requires overwriting someone else's changes. Continue unaffected work.
- Preserve existing user/agent changes. Never push to any remote or create external releases; only commit locally as part of the completed Post-Round Delivery Routine or when explicitly requested.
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
