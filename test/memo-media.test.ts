import { describe, expect, it } from 'vitest'
import { memoMedia, memoWithMedia } from '@/lib/memo-media'

const uri = 'ipfs://bafkreiabc123'
describe('memo media', () => {
  it('round-trips a note with a picture, a picture alone, and a note alone', () => {
    expect(memoMedia(memoWithMedia(' gm ', uri))).toEqual({ text: 'gm', mediaUri: uri })
    expect(memoMedia(memoWithMedia('', uri))).toEqual({ text: '', mediaUri: uri })
    expect(memoMedia(memoWithMedia('gm', null))).toEqual({ text: 'gm', mediaUri: null })
  })
  it('only reads a link at the end, never one mid-note', () => {
    expect(memoMedia(`see ${uri} here`).mediaUri).toBeNull()
    expect(memoMedia(`x${uri}`).mediaUri).toBeNull()
  })
})
