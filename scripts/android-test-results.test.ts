import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { formatAndroidTestResults, readAndroidTestResults } from './android-test-results'

const protocol = 'core/protocol/build/test-results/test'
const dataDebug = 'core/data/build/test-results/testDebugUnitTest'
const dataRelease = 'core/data/build/test-results/testReleaseUnitTest'
const app = 'app/build/test-results/testDebugUnitTest'

function withReports(run: (root: string) => void) {
    const base = realpathSync(tmpdir())
    const root = mkdtempSync(join(base, 'anyharness-junit-'))
    try {
        run(root)
    } finally {
        expect(dirname(realpathSync(root))).toBe(base)
        rmSync(root, { recursive: true, force: true })
    }
}

function report(root: string, path: string, xml: string, filename = 'TEST-sample.xml') {
    const directory = join(root, path)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, filename), xml)
}

const passing = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="SampleTest" tests="1" failures="0" errors="0" skipped="0">
    <properties/>
    <testcase classname="SampleTest" name="handles a &amp; b" time="0.1"/>
    <!-- <testcase><failure/></testcase> -->
    <system-out><![CDATA[<testcase><error/></testcase>]]></system-out>
</testsuite>`

const mixed = `<testsuite tests="4" name="OtherTest" skipped="1" failures="1" errors="1">
    <testcase name="success"/>
    <testcase name="ignored"><skipped/></testcase>
    <testcase name="failed"><failure message="private-message">private-stack</failure></testcase>
    <testcase name="error"><error type="Exception">private-error</error></testcase>
    <system-err>private-log</system-err>
</testsuite>`

test('counts real JUnit outcomes per Gradle task and never adds release runs to debug counts', () =>
    withReports(root => {
        for (const path of [protocol, dataDebug, dataRelease, app]) report(root, path, passing)
        report(root, dataDebug, mixed, 'TEST-other.xml')
        report(root, app, 'not a suite', 'unrelated.xml')
        const one = { suites: 1, tests: 1, passed: 1, failures: 0, errors: 0, skipped: 0 }
        const results = readAndroidTestResults(root, true)
        expect(results).toEqual([
            { task: ':core:protocol:test', ...one },
            { task: ':core:data:testDebugUnitTest', suites: 2, tests: 5, passed: 2, failures: 1, errors: 1, skipped: 1 },
            { task: ':core:data:testReleaseUnitTest', ...one },
            { task: ':app:testDebugUnitTest', ...one }
        ])
        expect(readAndroidTestResults(root)).toEqual([results[0], results[1], results[3]])
        const summary = formatAndroidTestResults(results)
        expect(summary).toContain(':core:data:testDebugUnitTest 通过 2，失败 1，错误 1，跳过 1')
        expect(summary).toContain(':core:data:testReleaseUnitTest 通过 1，失败 0，错误 0，跳过 0')
        expect(summary + JSON.stringify(results)).not.toContain('private-')
    }))

test('missing task directories, empty suites and repeated suites fail closed', () =>
    withReports(root => {
        expect(() => readAndroidTestResults(root)).toThrow(':core:protocol:test')
        report(root, protocol, passing)
        report(root, dataDebug, passing)
        report(root, app, passing)
        expect(() => readAndroidTestResults(root, true)).toThrow(':core:data:testReleaseUnitTest')
        report(root, dataRelease, 'irrelevant', 'other.xml')
        expect(() => readAndroidTestResults(root, true)).toThrow('没有 JUnit XML')
        report(root, dataRelease, '<testsuite tests="0" name="Empty" failures="0" skipped="0" errors="0"/>')
        expect(() => readAndroidTestResults(root, true)).toThrow('没有用例')
        expect(readAndroidTestResults(root)).toHaveLength(3)
        report(root, protocol, passing, 'TEST-duplicate.xml')
        expect(() => readAndroidTestResults(root)).toThrow('重复')
    }))

test('rejects invalid counts and mismatched case results without leaking report content', () =>
    withReports(root => {
        for (const path of [dataDebug, app]) report(root, path, passing)
        for (const xml of [
            '', '<private-output', passing + passing,
            passing.replace('testsuite', 'testsuites').replace('</testsuite>', '</testsuites>'),
            passing.replace('name="SampleTest"', ''),
            passing.replace('skipped="0"', ''),
            ...['-1', '1.0', '1e0', '2', 'NaN', '', '9007199254740992'].map(value =>
                passing.replace('tests="1"', `tests="${value}"`)),
            mixed.replace('failures="1"', 'failures="0"'),
            mixed.replace('errors="1"', 'errors="3"'),
            mixed.replace('<skipped/>', '<failure/>'),
            mixed.replace('<skipped/>', '<skipped/><error/>'),
            mixed.replace('<skipped/>', '<unknown/>')
        ]) {
            report(root, protocol, xml, 'TEST-private-filename.xml')
            let message = ''
            try {
                readAndroidTestResults(root)
            } catch (error) {
                message = String(error)
            }
            expect(message).toContain(':core:protocol:test')
            expect(message).not.toContain('private-')
            expect(message).not.toContain(root)
        }
    }))
