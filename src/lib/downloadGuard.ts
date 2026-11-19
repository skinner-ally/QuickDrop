/**
 * Защита от повторных скачиваний: «Скачать» без видимого отклика пользователь нажимал снова и снова и получал
 * десятки копий файла (0.2.4). Тот же файл (имя + размер) в течение окна не скачивается повторно.
 */
export const DOWNLOAD_REPEAT_MS = 3000

export function createDownloadGuard(windowMs: number = DOWNLOAD_REPEAT_MS) {
  const recent = new Map<string, number>()
  return {
    /** true — можно скачивать (и запомнить); false — тот же файл только что уже скачивался. */
    tryStart(key: string, now: number): boolean {
      for (const [k, at] of recent) if (now - at >= windowMs || now < at) recent.delete(k)
      if (recent.has(key)) return false
      recent.set(key, now)
      return true
    },
  }
}

/** Ключ файла для защиты от повторов. */
export function downloadKey(name: string, size: number): string {
  return `${size}:${name}`
}
