import { afterEach, describe, expect, it, vi } from 'vitest'
import { toMinorUnits, formatMinorUnits, formatCatalogPrice, formatBookingEstimate } from './money'

afterEach(() => vi.unstubAllEnvs())

describe('catalog price presentation', () => {
  it('only labels a verified KRW catalog and never rounds into a higher won', () => {
    vi.stubEnv('VITE_CATALOG_CURRENCY', 'KRW')
    expect(formatCatalogPrice(100000)).toBe('100,000원')
    expect(formatCatalogPrice(100000.99)).toBe('약 100,000원')
    expect(formatBookingEstimate(20000000n)).toBe('200,000원')
    expect(formatBookingEstimate(20000099n)).toBe('약 200,000원')
    expect(formatMinorUnits(20000099n)).toBe('200,000.99')
  })

  it('does not infer currency from the locale or relabel an unconfigured quote', () => {
    vi.stubEnv('VITE_CATALOG_CURRENCY', '')
    expect(formatCatalogPrice(100000)).toBe('100,000')
    expect(formatBookingEstimate(20000099n)).toBe('200,000.99')
  })
})

describe('exact display-only money', () => {
  it('formats zero, fractional values and large aggregated totals without float addition', () => {
    expect(formatMinorUnits(0n)).toBe('0.00')
    expect(formatMinorUnits(toMinorUnits(0.1) + toMinorUnits(0.2))).toBe('0.30')
    expect(formatMinorUnits(toMinorUnits(9999999999.99))).toBe('9,999,999,999.99')
    expect(formatMinorUnits(999999999999999999n)).toBe('9,999,999,999,999,999.99')
  })
  it.each([-1, NaN, Infinity, 0.001, 10000000000])(
    'rejects amounts outside backend scale/precision %s',
    (amount) => {
      expect(() => toMinorUnits(amount)).toThrow()
    },
  )
})
