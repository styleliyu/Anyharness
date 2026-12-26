import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { readWindowsProcessTable, WINDOWS_PROCESS_TABLE_COMMAND, windowsProcessTableCommand } from './windowsProcessStop'

function runProbe(script: string) {
    return promisify(execFile)('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true, timeout: 15_000, encoding: 'utf8',
    })
}

describe.skipIf(process.platform !== 'win32')('Windows native process snapshot', () => {
    it('omits a process that exited after lookup while the launcher still holds its handle', async () => {
        // Pause the owned child on stdin so the exit lands between lookup and marker extraction.
        const afterLookup = 'catch [System.ArgumentException] { continue }'
        const probe = windowsProcessTableCommand([process.pid])
            .replace(`@(${process.pid})`, '@($owned.Id)')
            .replace(afterLookup, [
                afterLookup,
                "  $owned.StandardInput.WriteLine('done')",
                '  $owned.StandardInput.Close()',
                "  if (-not $owned.WaitForExit(5000)) { throw 'Owned child did not exit' }",
            ].join('\n'))
        const { stdout } = await runProbe([
            "$ErrorActionPreference='Stop'",
            '$info=[System.Diagnostics.ProcessStartInfo]::new()',
            "$info.FileName=Join-Path ([System.Environment]::SystemDirectory) 'cmd.exe'",
            "$info.Arguments='/d /q /c set /p ownedProbe='",
            '$info.UseShellExecute=$false',
            '$info.CreateNoWindow=$true',
            '$info.RedirectStandardInput=$true',
            '$owned=[System.Diagnostics.Process]::Start($info)',
            'try {',
            probe,
            "  if (-not $owned.HasExited) { throw 'Owned child was not observed' }",
            '} finally { $owned.StandardInput.Close(); $owned.Dispose() }',
        ].join('\n'))
        expect(JSON.parse(stdout)).toEqual({ complete: true, processes: [] })
    }, 20_000)

    it('rejects a direct snapshot with an unknown exit state even when start time is readable', async () => {
        const probe = windowsProcessTableCommand([process.pid])
            .replace('[System.Diagnostics.Process]::GetProcessById($processId)', '$unknown')
        await expect(runProbe([
            '$unknown=[pscustomobject]@{ StartTime=[DateTime]::UtcNow; HasExited=$null }',
            '$unknown | Add-Member -MemberType ScriptMethod -Name Dispose -Value {}',
            probe,
        ].join('\n'))).rejects.toMatchObject({ code: 1 })
    }, 20_000)

    it('runs the generated command under Windows PowerShell with matching generation markers', async () => {
        const table = await readWindowsProcessTable(15_000, [process.pid], true)
        expect(table).not.toBeNull()
        expect(table!.get(process.pid)?.marker).toMatch(/^\d{4}-\d\d-\d\dT/)
        expect(table!.get(process.pid)?.parentPid).toBeGreaterThanOrEqual(0)
        expect(table!.get(process.pid)?.name).toBeTruthy()
        const direct = await readWindowsProcessTable(15_000, [process.pid])
        expect(direct?.get(process.pid)?.marker).toBe(table!.get(process.pid)?.marker)
    }, 40_000)

    it('uses invariant generation markers under a non-Gregorian current culture', () => {
        const culture = "[System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::GetCultureInfo('th-TH')\n"
        const marker = (command: string): string => {
            const output = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', culture + command], {
                windowsHide: true, timeout: 15_000, stdio: 'pipe', encoding: 'utf8',
            })
            return JSON.parse(output).processes[0].CreationDate
        }

        const direct = marker(windowsProcessTableCommand([process.pid]))
        const cim = marker(windowsProcessTableCommand([process.pid], true))
        expect(direct).toBe(cim)
    }, 40_000)

    it('represents a missing process as a complete empty filtered snapshot', async () => {
        const table = await readWindowsProcessTable(15_000, [2147483647])
        expect(table).not.toBeNull()
        expect(table!.size).toBe(0)
    }, 20_000)

    it('exits unsuccessfully when CIM fails instead of emitting a partial success table', () => {
        const script = "function Get-CimInstance { throw 'simulated CIM failure' }\n" + WINDOWS_PROCESS_TABLE_COMMAND
        expect(() => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
            windowsHide: true, timeout: 15_000, stdio: 'pipe',
        })).toThrow()
    }, 20_000)
})
