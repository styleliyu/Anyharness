import { CREATABLE_AGENT_FLAVORS, getFlavorLabel } from '@hapi/protocol'

export function printCliHelp(): void {
    const agents = [...CREATABLE_AGENT_FLAVORS].sort().map((agent) => (
        `  ${`hapi ${agent}`.padEnd(26)} ${getFlavorLabel(agent)}`
    )).join('\n')

    console.log(`AnyHarness CLI - Coding agents with remote control

Usage:
  hapi                       Choose an agent interactively
  hapi <agent> [options]      Start an agent session
  hapi <command> [options]    Run an AnyHarness command

Agents:
${agents}

Commands:
  hapi host                  Start the unified Hub + Runner host
  hapi hub [--relay]         Start the Hub server
  hapi server                Alias for hapi hub
  hapi runner                Manage the background runner
  hapi mcp                   Start the MCP stdio bridge

Options:
  -h, --help                 Show help
  -v, --version              Show version

Examples:
  hapi host                  Start the unified local host
  hapi codex --yolo          Start Codex with automatic approvals
  hapi agy                   Start Antigravity`)
}
