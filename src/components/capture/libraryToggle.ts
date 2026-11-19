/**
 * Переключатель «Сразу в базу знаний» в быстрой записи.
 * Запись с категорией или тегами уже разобрана — переключатель включается сам. Решение пользователя главнее:
 * тронул переключатель руками — правило для этой записи больше не действует.
 */
export interface LibraryToggle {
  on: boolean
  /** Включён правилом, а не пользователем: снятие категории и тегов выключает его обратно. */
  auto: boolean
  /** Пользователь менял переключатель сам. */
  touched: boolean
}

export const LIBRARY_TOGGLE_INITIAL: LibraryToggle = { on: false, auto: false, touched: false }

/** Состояние после изменения категории/тегов. Без изменений возвращает тот же объект (для правки состояния в рендере). */
export function syncLibraryToggle(state: LibraryToggle, organized: boolean): LibraryToggle {
  if (state.touched) return state
  if (organized && !state.on) return { on: true, auto: true, touched: false }
  if (!organized && state.on && state.auto) return LIBRARY_TOGGLE_INITIAL
  return state
}

/** Пользователь сам переключил. */
export function setLibraryToggleByUser(on: boolean): LibraryToggle {
  return { on, auto: false, touched: true }
}

/** Чтение из черновика sessionStorage: чужое или повреждённое — начальное состояние. */
export function readLibraryToggle(raw: unknown): LibraryToggle {
  if (!raw || typeof raw !== 'object') return LIBRARY_TOGGLE_INITIAL
  const r = raw as Record<string, unknown>
  if (typeof r.on !== 'boolean' || typeof r.auto !== 'boolean' || typeof r.touched !== 'boolean') return LIBRARY_TOGGLE_INITIAL
  return { on: r.on, auto: r.on && r.auto, touched: r.touched }
}
