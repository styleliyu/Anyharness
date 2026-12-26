export function printRunnerReady(workspaceRoots: readonly string[] | undefined): void {
    console.log('Hapi runner started.')
    if (workspaceRoots === undefined) {
        console.log('  No workspace limit is configured. Use --workspace-root to limit access.')
    } else if (workspaceRoots.length === 0) {
        console.log('  No workspace is available. Configure a workspace before starting sessions.')
    } else {
        console.log(`  Workspace roots: ${workspaceRoots.length}`)
    }
    console.log('Waiting for sessions. Press Ctrl+C to stop.')
}
