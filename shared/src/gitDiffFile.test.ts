import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { GitDiffFileRequestSchema, WorkspaceGitDiffFileRequestSchema } from './apiTypes'

describe('single-file Git diff requests', () => {
    it('validates the same nonempty paths for sessions and workspace runners', () => {
        for (const schema of [GitDiffFileRequestSchema, WorkspaceGitDiffFileRequestSchema]) {
            const single = { cwd: '/workspace', filePath: 'one.ts', staged: false }
            expect(schema.parse(single)).toEqual(single)
            expect(schema.safeParse({ ...single, filePath: '' }).success).toBe(false)
            expect(schema.safeParse({ ...single, originalPath: '' }).success).toBe(false)
            expect(schema.safeParse({ ...single, originalPath: null }).success).toBe(false)
            expect(schema.safeParse({ ...single, originalPath: ['old.ts'] }).success).toBe(false)
        }
        const request = { filePath: 'new.ts', originalPath: 'old.ts' }
        expect(GitDiffFileRequestSchema.parse(request)).toEqual(request)
        expect(WorkspaceGitDiffFileRequestSchema.safeParse(request).success).toBe(false)
    })

    it('keeps porcelain v2 destination-first order and the corresponding pure rename patch', () => {
        const fixture = JSON.parse(readFileSync(new URL('../fixtures/git/rename.json', import.meta.url), 'utf8'))
        expect(fixture.fixtureVersion).toBe(1)
        const { path, originalPath, staged } = fixture.request
        const request = { cwd: '/workspace', filePath: path, originalPath, staged }
        expect(GitDiffFileRequestSchema.parse(request)).toEqual(request)
        expect(WorkspaceGitDiffFileRequestSchema.parse(request)).toEqual(request)
        expect(fixture.status).toEndWith(` R100 ${path}\t${originalPath}\n`)
        expect(fixture.numstat).toBe('0\t0\tsrc/{旧 名称.ts => 新 名称.ts}\n')
        expect(fixture.response).toEqual({
            success: true,
            exitCode: 0,
            stderr: '',
            stdout: `diff --git a/${originalPath} b/${path}\nsimilarity index 100%\nrename from ${originalPath}\nrename to ${path}\n`
        })
    })
})
