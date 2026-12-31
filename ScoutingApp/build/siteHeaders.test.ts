import { describe, expect, it } from 'vitest'
import { RECORDER_ISOLATION_HEADERS } from './isolateRecorder'
import { siteHeaders } from './siteHeaders'

describe('public/_headers', () => {
  const headers = siteHeaders()

  it('isolates the recorder like the dev server, workers included', () => {
    expect(headers['/record.html']).toEqual(RECORDER_ISOLATION_HEADERS)
    expect(headers['/assets/*']).toEqual({
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    })
  })

  it('refuses framing, and plain HTTP, on every page', () => {
    expect(headers['/*']).toMatchObject({
      'Content-Security-Policy': "frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
      'Strict-Transport-Security': 'max-age=31536000',
    })
  })

  it('leaves out the paths the API server answers', () => {
    expect(Object.keys(headers).filter((path) => /^\/(api|models)\//.test(path))).toEqual([])
  })
})
