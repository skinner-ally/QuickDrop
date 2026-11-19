import { describe, expect, it } from 'vitest'
import { createDownloadGuard, downloadKey } from './downloadGuard'

describe('защита от повторных скачиваний', () => {
  it('тот же файл в течение окна не скачивается повторно', () => {
    const g = createDownloadGuard(3000)
    const key = downloadKey('tokens.local.txt', 432)
    expect(g.tryStart(key, 1000)).toBe(true)
    expect(g.tryStart(key, 1500)).toBe(false)
    expect(g.tryStart(key, 3999)).toBe(false)
    expect(g.tryStart(key, 4000)).toBe(true)
  })

  it('другой файл или другой размер — не повтор', () => {
    const g = createDownloadGuard(3000)
    expect(g.tryStart(downloadKey('a.txt', 1), 0)).toBe(true)
    expect(g.tryStart(downloadKey('b.txt', 1), 10)).toBe(true)
    expect(g.tryStart(downloadKey('a.txt', 2), 20)).toBe(true)
  })

  it('часы ушли назад — старая отметка не блокирует навсегда', () => {
    const g = createDownloadGuard(3000)
    const key = downloadKey('a.txt', 1)
    expect(g.tryStart(key, 10_000)).toBe(true)
    expect(g.tryStart(key, 5_000)).toBe(true)
  })
})
