# AGENTS.md

## AnyHarness

AnyHarness is a mobile-first workbench for Antigravity, Codex, and DeepSeek Harness. The Windows host manages the local Hub and CLI. Android uses REST and SSE. CLI sessions use Socket.IO `/cli`.

## Read the active slice

Start at the [docs index](docs/anyharness/README.md) and [roadmap](docs/anyharness/ROADMAP.md). For version work, open the version's `EXECUTION.md` and read only the active Stage. Load its listed PRD and DESIGN anchors, including `DESIGN.md#rl-all`. Keep completed stages and archived specs out of the implementation context.

Pass the active Stage's Exit Gate and record commands, exit codes, known limits, and the Handoff Snapshot in `EXECUTION.md`. On sign-off, archive the PRD, DESIGN, and EXECUTION files read-only. Use concise Chinese for live step lists and focus labels.

Latest local release handoff: [v0.20.0 EXECUTION](docs/anyharness/versions/v0.20.0/EXECUTION.md#stage-2-双端交付).

## Task boundaries

- Preserve existing user and agent changes. Keep Git work local. Do not push, add remotes, or create external releases. Commit on `main` for completed stage delivery or explicit requests.
- Fix causes inside the requested scope. Keep contract changes free of legacy shims. Ask when a missing decision changes behavior or a step would overwrite unrelated work.
- Use tests and typechecks that match the changed package. For shared contracts, also run affected consumers and Android conformance. For documentation, check content, local links, and diff.
- Run Hub and Electron smoke checks with isolated `HAPI_HOME` and `ANYHARNESS_DESKTOP_HOME`. Use a PID or process tree owned by the check when cleaning up.

## Delivery

Run `bun run deliver` for a complete Windows and Android delivery or `bun run deliver:hot` for a same-version local refresh. Use [verify-anyharness](.agents/skills/verify-anyharness/SKILL.md) for runtime acceptance. Review the diff and Git status before the local release commit. Link `android/app/build/outputs/apk/debug/app-debug.apk` in the handoff and identify the installed LAN/HTTPS OTA copy.

## Where to look

| Area | Entry |
| --- | --- |
| Product and release stages | [Product](docs/anyharness/PRODUCT.md), [version index](docs/anyharness/README.md) |
| Feature, source and test map | [Development](docs/anyharness/DEVELOPMENT.md), [checks and delivery](scripts/README.md) |
| CLI wrappers and lifecycle | [CLI](cli/README.md), [session lifecycle invariants](cli/README.md#session-lifecycle-invariants) |
| Hub auth, REST and sync | [Hub](hub/README.md) |
| Desktop host | [Desktop](desktop/README.md) |
| Android SDK, Gradle and conformance | [Android](android/README.md) |

Use Bun workspace scripts at the root or `bun run --cwd <package> ...`. Use the Gradle wrapper in `android/`. TypeScript is strict and uses four-space indentation. Runtime schemas are in `shared/src/schemas.ts`.

## Cross-component invariants

- Keep Socket.IO namespace isolation with `CLI_API_TOKEN:<namespace>`. Apply the same ownership checks to REST and SSE.
- Keep metadata and state version checks monotonic. Permission options come from `shared/src/modes.ts` and session capabilities.
- Keep `shared/fixtures/**` synchronized with Shared and Android protocol/data conformance. Update real producers and consumers together.
- Preserve the Desktop workspace sandbox and credential redaction. Keep the CLI host event loop free of synchronous subprocess calls.
