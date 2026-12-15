import { describe, expect, it } from 'vitest'
import { mediaProblem } from '@/lib/store-items'

const file = (name: string, type: string, size = 1) =>
  ({ name, type, size }) as File

describe('mediaProblem', () => {
  it('accepts every item media type, and text files a browser left untyped', () => {
    for (const chosen of [file('a.png', 'image/png'), file('a.pdf', 'application/pdf'), file('notes.md', ''), file('a.txt', 'application/octet-stream')]) {
      expect(mediaProblem(chosen)).toBeNull()
    }
  })

  it('says why a file is refused', () => {
    expect(mediaProblem(file('a.png', 'image/png', 0))).toMatch(/empty/)
    expect(mediaProblem(file('a.zip', 'application/zip'))).toMatch(/Choose an image/)
    expect(mediaProblem(file('a.mp4', 'video/mp4', 500 * 1024 * 1024 + 1))).toBe('Media must be 500 MB or smaller.')
  })
})
