import test from 'node:test'
import assert from 'node:assert/strict'
import { homeSections, mixVideos } from '../src/renderer/views/home-feed.mjs'

test('only the selected visible provider can supply Home', () => {
  assert.deepEqual(homeSections('local', false, true), ['gaming', 'sports', 'podcasts'])
  assert.deepEqual(homeSections('local', true, false), [])
  assert.deepEqual(homeSections('invidious', false, true), [])
  assert.deepEqual(homeSections('invidious', true, false), ['popular'])
  assert.deepEqual(homeSections('unknown', false, false), [])
})

test('round robin tolerates missing feeds, keeps the first copy, and leaves caches intact', () => {
  const a = { videoId: 'a' }
  const b = { videoId: 'b' }
  const c = { videoId: 'c' }
  const cached = Object.freeze([a, c])
  assert.deepEqual(mixVideos([[], cached, [b, { ...a, duplicate: true }, null, {}]]), [a, b, c])
  assert.deepEqual(mixVideos([]), [])
})
