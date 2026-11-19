import { extensionMessageToInput, parseExtensionMessage } from '@/lib/extensionCapture'
import type { NewItemInput } from '@/types'

/**
 * Сообщение с телефона (Shortcut или PWA) устроено так же, как у расширения браузера: v=1, kind
 * (page | link | selection), url, title, text. Разбор и пределы общие — меняются в одном месте.
 * Отличие одно: источник записи — `share`; запись всегда падает во «Входящие».
 */
export function phoneMessageToInput(raw: unknown): NewItemInput {
  const input = extensionMessageToInput(parseExtensionMessage(raw))
  return { ...input, source: 'share' }
}
