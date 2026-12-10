---
name: verify-anyharness
description: Run AnyHarness runtime smoke checks with an isolated Hub, Electron workbench, and Android conformance suites. Use for release gates and for changes whose behavior needs real HTTP, SSE, Desktop UI, or cross-platform protocol verification.
---

# Verify AnyHarness

Run `bun run verify:anyharness` from the workspace root for the release gate. For a targeted change, look up the scenario and run it with `--only`. [Feature index](features/README.md)

The runner creates separate Hub and Electron homes, binds test servers to loopback, and tears down its own processes and scratch directory. Run it after delivery has cleaned packaging artifacts so the development Electron shell has no backend executable to auto-start. Save terminal output outside the repository when you need handoff evidence.

Report a scenario as passed only when its `[PASS]` line appears and the command exits `0`. Record the first failing assertion and rerun the same scenario after repair.
