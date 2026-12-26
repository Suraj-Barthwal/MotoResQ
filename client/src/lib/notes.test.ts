import { expect, test } from 'vitest'
import { t } from './i18n'
import { linkOf, say } from './notes'

test('notifications are filled with what happened', () => {
  expect(say(t.notes, { kind: 'completed', data: { total_paise: 12345600 } })[1]).toContain('₹1,23,456')
  expect(say(t.notes, { kind: 'message', data: { from: 'driver', text: 'By the {gate}' } })).toEqual(['Message from the driver', 'By the {gate}'])
  expect(say(t.notes, { kind: 'message', data: { from: 'driver', text: '' } })[1]).toBe(t.notes.longMessage)
  expect(say(t.notes, { kind: 'from-a-newer-server', data: {} })[0]).toBe(t.notes.other)
  for (const kind of Object.keys(t.notes.kinds)) expect(say(t.notes, { kind, data: {} }).join()).not.toMatch(/undefined|NaN/)
})
test('a tap opens the page of the reader’s side of the trip', () => {
  expect([['driver', 'message'], ['customer', 'message'], ['provider', 'message'], ['provider', 'job_done']].map(([side, kind]) => linkOf({ side, kind, trip_id: '7' }))).toEqual(['/driver', '/trip/7', '/provider', '/provider?tab=history'])
})
