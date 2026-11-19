import type { Item } from '@/types'

/**
 * С 0.2.5 корзина — это бывший архив (status 'archive') с отметкой archivedAt, от которой считается автоочистка.
 * Прежняя корзина (deletedAt) переводится сюда: обновлением базы (Dexie v4) и при импорте старой копии.
 *
 * Правила (запись меняется на месте, true — что-то поменялось):
 *  - deletedAt → status 'archive' (прежний статус — в prevStatus, если запись не была в архиве), archivedAt = deletedAt:
 *    отсчёт срока продолжается с момента удаления;
 *  - запись в архиве без archivedAt получает archivedAt = now: давно заархивированное не исчезает сразу;
 *  - у записи вне корзины archivedAt не остаётся.
 * updatedAt не меняется: это перенос данных, а не правка пользователя.
 */
export function migrateToArchiveTrash(item: Item, now: number): boolean {
  let changed = false
  if (item.deletedAt !== undefined) {
    const at = item.deletedAt
    delete item.deletedAt
    if (item.status !== 'archive') {
      item.prevStatus = item.status
      item.status = 'archive'
    }
    item.archivedAt = typeof at === 'number' && Number.isFinite(at) && at > 0 && at <= now ? at : now
    changed = true
  }
  if (item.status === 'archive') {
    const at = item.archivedAt
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0 || at > now) {
      item.archivedAt = now
      changed = true
    }
  } else if (item.archivedAt !== undefined) {
    delete item.archivedAt
    changed = true
  }
  return changed
}

/** Запись в корзине: status 'archive' (с 0.2.5) или прежняя корзина (deletedAt, только из старой копии до переноса). */
export function isInTrash(item: Pick<Item, 'status' | 'deletedAt'>): boolean {
  return item.status === 'archive' || item.deletedAt !== undefined
}

/** Когда запись попала в корзину (от этого считается автоочистка); не в корзине или отметки нет — undefined. */
export function trashedAtOf(item: Pick<Item, 'status' | 'deletedAt' | 'archivedAt'>): number | undefined {
  if (item.deletedAt !== undefined) return item.deletedAt
  return item.status === 'archive' ? item.archivedAt : undefined
}
