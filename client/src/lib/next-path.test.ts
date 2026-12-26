import { expect, test } from 'vitest'
import { safeNext } from './next-path'

test('only same-site paths are followed after sign-in', () => {
  expect(safeNext('/provider')).toBe('/provider')
  expect(safeNext('/invite')).toBe('/invite')
  for (const bad of [null, '', 'https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/a?b=//c']) expect(safeNext(bad)).toBeNull()
})
