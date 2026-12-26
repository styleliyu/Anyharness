import { expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { activityFixturePath, generateActivityFixture } from './generate-activity-fixture'

it('keeps the Android activity fixture aligned with the Hub response', () => {
    const fixture = readFileSync(activityFixturePath, 'utf8').replace(/\r\n/g, '\n')
    expect(fixture).toBe(generateActivityFixture())
})
