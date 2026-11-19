import { detectInput } from '@/lib/detect'
import type { NewItemInput } from '@/types'
import {
  EXT_ERR_EMPTY_TEXT,
  EXT_ERR_NO_URL,
  type ExtensionMessage,
} from './extensionMessage'

// Разбор и пределы сообщений вынесены в extensionMessage.ts без зависимостей: тот же разбор работает в Worker ящика.
export * from './extensionMessage'


/** Ведущие пустые строки и хвостовые пробелы убираются; отступ первой строки кода сохраняется. */
function trimCode(s: string): string {
  return s.replace(/^(?:[ \t]*\n)+/, '').trimEnd()
}

/** Запись для createItem: всегда во «Входящие», источник — расширение. */
export function extensionMessageToInput(msg: ExtensionMessage): NewItemInput {
  const base = { status: 'inbox', source: 'extension' } as const
  if (msg.kind !== 'selection') {
    if (!msg.url) throw new Error(EXT_ERR_NO_URL)
    return msg.title ? { type: 'link', url: msg.url, title: msg.title, ...base } : { type: 'link', url: msg.url, ...base }
  }
  const text = msg.text ?? ''
  if (!text.trim()) throw new Error(EXT_ERR_EMPTY_TEXT)
  const det = detectInput(text)
  if (det.type === 'link' && det.url) return { type: 'link', url: det.url, ...base }
  if (det.type === 'code') {
    // Адрес источника в код не дописывается: он испортил бы исходник. Название страницы — заголовок.
    const input: NewItemInput = { type: 'code', content: trimCode(det.stripped ?? text), ...base }
    if (det.language) input.language = det.language
    if (msg.title) input.title = msg.title
    return input
  }
  const content = text.trim() + (msg.url ? `\n\nИсточник: ${msg.url}` : '')
  return { type: 'text', content, ...base }
}
