import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { windowsProcessTreeCimCommand } from './process'

const commandTimeoutMs = 15_000
const testOptions = { timeout: commandTimeoutMs + 5_000 }

function runQuery(script: string, expectedExitCode: 0 | 1): string {
    const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8', windowsHide: true, timeout: commandTimeoutMs
    })
    if (result.error) throw result.error
    expect(result.status, result.stderr).toBe(expectedExitCode)
    return result.stdout
}

// Execute the actual generated WinPS query against an in-memory CIM fixture.
// No process is signalled by this test.
describe.skipIf(process.platform !== 'win32')('Windows process-tree query', () => {
    it('uses one CIM enumeration across the Windows PID range and terminates on parent cycles', testOptions, () => {
        const setup = `
$script:calls=0
$script:rows=@(
    [pscustomobject]@{ProcessId=100;ParentProcessId=300},
    [pscustomobject]@{ProcessId=200;ParentProcessId=100},
    [pscustomobject]@{ProcessId=300;ParentProcessId=200},
    [pscustomobject]@{ProcessId=[uint32]3000000000;ParentProcessId=200},
    [pscustomobject]@{ProcessId=400;ParentProcessId=[uint32]4000000000},
    [pscustomobject]@{ProcessId=$PID;ParentProcessId=0}
)
function Get-CimInstance {
    param([string]$ClassName,[string]$Filter)
    $script:calls++
    if($Filter){
        $parent=[int]($Filter -replace 'ParentProcessId=','')
        return $script:rows|Where-Object ParentProcessId -eq $parent
    }
    return $script:rows
}
`
        const output = runQuery(setup + windowsProcessTreeCimCommand(100) + '\n"COUNT:$script:calls"', 0)
        expect(output).toContain('OK:3000000000,300,200,100')
        expect(output).toContain('COUNT:1')
    })

    it('never emits a success sentinel when CIM enumeration fails', testOptions, () => {
        const script = "function Get-CimInstance { throw 'fixture CIM failure' }\n" + windowsProcessTreeCimCommand(100)
        expect(runQuery(script, 1)).not.toContain('OK:')
    })

    it.each(['@()', '@([pscustomobject]@{ProcessId=100;ParentProcessId=0})'])(
        'rejects an empty or partial enumeration without success: %s', testOptions, (rows) => {
            const script = `function Get-CimInstance { ${rows} }\n` + windowsProcessTreeCimCommand(100)
            expect(runQuery(script, 1)).not.toContain('OK:')
        }
    )
})
