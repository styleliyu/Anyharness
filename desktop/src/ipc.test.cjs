const { describe, expect, test } = require('bun:test');
const fs = require('node:fs');
const path = require('node:path');

describe('desktop ipc.cjs launcher hygiene', () => {
    test('spawnDetached hides windows by default and awaits spawn event before resolving', () => {
        const src = fs.readFileSync(path.join(__dirname, 'main', 'ipc.cjs'), 'utf8');
        expect(src).toContain("child.once('spawn'");
        expect(src).toContain("child.once('error'");
        expect(src).toContain('windowsHide: !showWindow');
        expect(src).not.toContain("'code.cmd'");
    });
});
