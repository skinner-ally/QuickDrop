import { describe, expect, it } from 'vitest'
import {
  LIBRARY_TOGGLE_INITIAL,
  readLibraryToggle,
  setLibraryToggleByUser,
  syncLibraryToggle,
} from './libraryToggle'

describe('«Сразу в базу знаний» в быстрой записи', () => {
  it('категория или тег включают переключатель сами', () => {
    const s = syncLibraryToggle(LIBRARY_TOGGLE_INITIAL, true)
    expect(s).toEqual({ on: true, auto: true, touched: false })
  })

  it('без изменений возвращает тот же объект', () => {
    expect(syncLibraryToggle(LIBRARY_TOGGLE_INITIAL, false)).toBe(LIBRARY_TOGGLE_INITIAL)
    const on = syncLibraryToggle(LIBRARY_TOGGLE_INITIAL, true)
    expect(syncLibraryToggle(on, true)).toBe(on)
  })

  it('сняли категорию и теги — включённый правилом выключается', () => {
    const on = syncLibraryToggle(LIBRARY_TOGGLE_INITIAL, true)
    expect(syncLibraryToggle(on, false).on).toBe(false)
  })

  it('выключил руками — правило больше не включает', () => {
    const off = setLibraryToggleByUser(false)
    expect(syncLibraryToggle(off, true)).toBe(off)
  })

  it('включил руками — снятие категории его не трогает', () => {
    const on = setLibraryToggleByUser(true)
    expect(syncLibraryToggle(on, false)).toBe(on)
  })

  it('черновик: мусор — начальное состояние, корректное читается', () => {
    expect(readLibraryToggle(undefined)).toBe(LIBRARY_TOGGLE_INITIAL)
    expect(readLibraryToggle({ on: 'да' })).toBe(LIBRARY_TOGGLE_INITIAL)
    expect(readLibraryToggle({ on: false, auto: false, touched: true })).toEqual({ on: false, auto: false, touched: true })
    // auto без on не бывает
    expect(readLibraryToggle({ on: false, auto: true, touched: false }).auto).toBe(false)
  })
})
