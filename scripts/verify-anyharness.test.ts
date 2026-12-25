import { expect, test } from 'bun:test'
import type { WindowsProcessTable } from '../cli/src/utils/windowsProcessStop'
import { ownedWindowsDescendants, remainingWindowsDescendants } from './verify-anyharness'

const child = { pid: 10, exitCode: null, signalCode: null, killed: false }
const start = '2026-12-25T12:00:00.0000000Z'
const later = '2026-12-25T12:00:01.0000000Z'
function snapshot(...rows: [number, number, string | null][]): WindowsProcessTable {
    return new Map(rows.map(([pid, parentPid, marker]) => [pid, { parentPid, marker, name: '', commandLine: '' }]))
}

test('captures grandchildren independently of row order and waits past the exit of their parent', () => {
    const table = snapshot([30, 20, later], [20, 10, start], [10, 1, start], [40, 1, start])
    const owned = ownedWindowsDescendants(child, 1, start, table)
    expect(owned).toEqual(new Map([[20, start], [30, later]]))
    const next = snapshot([10, 1, later], [30, 20, later], [50, 30, later])
    expect(remainingWindowsDescendants(owned!, next)).toEqual(new Map([[30, later]]))
})

test('a reused PID and a missing PID both confirm the original instances exited', () => {
    const owned = new Map([[20, start], [30, start]])
    expect(remainingWindowsDescendants(owned, snapshot([20, 10, later])).size).toBe(0)
})

test('an unavailable snapshot or missing creation time cannot confirm exit', () => {
    const owned = new Map([[20, start]])
    expect(remainingWindowsDescendants(owned, null)).toEqual(owned)
    expect(remainingWindowsDescendants(owned, snapshot([20, 10, null]))).toEqual(owned)
})

test('refuses tree termination without a matching live child of this verifier', () => {
    const table = snapshot([10, 1, start])
    expect(ownedWindowsDescendants(child, 1, start, table)).toEqual(new Map())
    expect(ownedWindowsDescendants(child, 1, start, null)).toBeNull()
    expect(ownedWindowsDescendants(child, 1, start, snapshot())).toBeNull()
    expect(ownedWindowsDescendants(child, 1, null, table)).toBeNull()
    expect(ownedWindowsDescendants(child, 2, start, table)).toBeNull()
    expect(ownedWindowsDescendants(child, 1, start, snapshot([10, 1, start], [1, 10, start]))).toBeNull()
    expect(ownedWindowsDescendants(child, 1, start, snapshot([10, 1, later]))).toBeNull()
    expect(ownedWindowsDescendants({ ...child, exitCode: 0 }, 1, start, table)).toBeNull()
    expect(ownedWindowsDescendants({ ...child, signalCode: 'SIGTERM' }, 1, start, table)).toBeNull()
    expect(ownedWindowsDescendants({ ...child, killed: true }, 1, start, table)).toBeNull()
})

test('refuses a tree with a missing or impossible descendant creation time', () => {
    for (const marker of [null, start]) {
        const table = snapshot([10, 1, later], [20, 10, marker])
        expect(ownedWindowsDescendants(child, 1, later, table)).toBeNull()
    }
})
