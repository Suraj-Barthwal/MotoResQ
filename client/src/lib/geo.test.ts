import { expect, test } from 'vitest'
import { decodePolyline, distance, minutes } from './geo'

test('decodes the published polyline example', () => {
  expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]])
  expect(decodePolyline('')).toEqual([])
})
test('distances and times read naturally', () => {
  expect([10, 440, 949, 951, 12345].map(distance)).toEqual(['50 m', '450 m', '950 m', '1.0 km', '12.3 km'])
  expect([0, 60, 61, 600].map(minutes)).toEqual([1, 1, 2, 10])
})
