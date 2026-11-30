import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MARK } from '../src/shared/logo'

const svg = (name: string) => readFileSync(join(import.meta.dirname, '../build', name), 'utf8')
const paths = (text: string) => [...text.matchAll(/ d="([^"]+)"/g)].map((m) => m[1])

// The interface draws the silhouette from shared/logo.ts. The dock icon paints the same ribbon.
describe('logo', () => {
  it('keeps the isometric ribbon silhouette', () => {
    expect(createHash('sha256').update(MARK).digest('hex')).toBe('aa9d09b3ee8352dc4d068c506da145bd1b8776691e3aa23b33d51709a8b0dc4a')
  })
  it('matches build/logo.svg', () => {
    expect(paths(svg('logo.svg'))).toEqual([MARK])
  })
  it('matches build/wordmark.svg', () => {
    const wordmark = svg('wordmark.svg')
    expect(paths(wordmark)).toEqual([MARK])
    expect(wordmark).toContain('>Noe Taker<')
  })
  it('paints the ribbon on a black icon tile', () => {
    const icon = svg('icon.svg')
    expect(icon).toContain('fill="#000000"')
    expect(icon).toContain('fill="#F6F3EC"')
  })
})
