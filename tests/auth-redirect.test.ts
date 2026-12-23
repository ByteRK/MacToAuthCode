import { describe, expect, it } from 'vitest'
import { safeInternalPath } from '../web/utils/authRedirect.js'

describe('post-login redirect validation', () => {
  it('accepts same-origin deep links including query strings', () => {
    expect(safeInternalPath('/allocations?pid=U7H9Vi6d')).toBe('/allocations?pid=U7H9Vi6d')
    expect(safeInternalPath('/logs?batch=3')).toBe('/logs?batch=3')
    expect(safeInternalPath(['/inventory?pid=P1'])).toBe('/inventory?pid=P1')
  })

  it('rejects external, protocol-relative and login-loop destinations', () => {
    for (const value of ['https://evil.example/', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/login', '/login?redirect=/x', '', null, undefined, 12]) {
      expect(safeInternalPath(value), String(value)).toBeNull()
    }
  })
})
