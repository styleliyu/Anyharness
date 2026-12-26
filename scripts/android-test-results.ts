import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const tasks = [
    ':core:protocol:test',
    ':core:data:testDebugUnitTest',
    ':core:data:testReleaseUnitTest',
    ':app:testDebugUnitTest'
] as const

type AndroidTask = typeof tasks[number]

export type AndroidTestResult = {
    task: AndroidTask
    suites: number
    tests: number
    passed: number
    failures: number
    errors: number
    skipped: number
}

function readSuite(path: string, task: AndroidTask): Bun.XML.Node {
    try {
        return Bun.XML.parse(readFileSync(path), { compact: false })
    } catch {
        // Parser errors may quote output captured from the test process.
        throw new Error(`${task} 无法读取或解析 JUnit XML 报告`)
    }
}

function* elements(node: Bun.XML.Node) {
    for (const child of node.children) {
        if (typeof child === 'object' && 'name' in child) yield child
    }
}

function countSuite(suite: Bun.XML.Node, task: AndroidTask) {
    const counts = { tests: 0, failures: 0, errors: 0, skipped: 0 }
    for (const item of elements(suite)) {
        if (['properties', 'system-out', 'system-err'].includes(item.name)) continue
        if (item.name !== 'testcase') throw new Error(`${task} 的 JUnit 套件结构无效`)
        counts.tests++
        let completed = false
        for (const child of elements(item)) {
            if (['properties', 'system-out', 'system-err'].includes(child.name)) continue
            if (completed) throw new Error(`${task} 的单个用例包含多个结果`)
            switch (child.name) {
                case 'failure': counts.failures++; break
                case 'error': counts.errors++; break
                case 'skipped': counts.skipped++; break
                default: throw new Error(`${task} 的 JUnit 用例结果无效`)
            }
            completed = true
        }
    }
    if (counts.tests === 0) throw new Error(`${task} 的 JUnit 套件没有用例`)
    for (const [field, actual] of Object.entries(counts)) {
        if (suite.attributes[field] !== String(actual)) {
            throw new Error(`${task} 的 JUnit 报告 ${field} 数量缺失、无效或与用例不符`)
        }
    }
    return counts
}

function readTask(root: string, task: AndroidTask): AndroidTestResult {
    const parts = task.slice(1).split(':')
    const directory = join(root, ...parts.slice(0, -1), 'build', 'test-results', parts[parts.length - 1])
    let files
    try {
        files = readdirSync(directory, { withFileTypes: true }).filter(file => /^TEST-.*\.xml$/.test(file.name))
    } catch {
        throw new Error(`${task} 无法读取 JUnit 报告目录`)
    }
    if (!files.length) throw new Error(`${task} 没有 JUnit XML 报告`)

    const names = new Set<string>()
    const result = { task, suites: files.length, tests: 0, passed: 0, failures: 0, errors: 0, skipped: 0 }
    for (const file of files) {
        if (!file.isFile()) throw new Error(`${task} 的 JUnit 报告不是普通文件`)
        const suite = readSuite(join(directory, file.name), task)
        const name = suite.attributes.name?.trim()
        if (suite.name !== 'testsuite' || !name || names.has(name)) {
            throw new Error(`${task} 的 JUnit 套件无效或重复`)
        }
        names.add(name)
        const counts = countSuite(suite, task)
        result.tests += counts.tests
        result.failures += counts.failures
        result.errors += counts.errors
        result.skipped += counts.skipped
    }
    result.passed = result.tests - result.failures - result.errors - result.skipped
    return result
}

/** Debug and release can execute the same data tests. Keep their results separate. */
export function readAndroidTestResults(androidRoot: string, includeReleaseData = false): AndroidTestResult[] {
    return tasks.filter(task => includeReleaseData || task !== ':core:data:testReleaseUnitTest')
        .map(task => readTask(androidRoot, task))
}

export function formatAndroidTestResults(results: readonly AndroidTestResult[]): string {
    return results.map(row => `${row.task} 通过 ${row.passed}，失败 ${row.failures}，错误 ${row.errors}，跳过 ${row.skipped}`)
        .join(' | ')
}
