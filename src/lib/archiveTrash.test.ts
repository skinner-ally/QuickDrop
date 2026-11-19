import { describe, expect, it } from 'vitest'
import type { Item } from '@/types'
import { migrateToArchiveTrash } from './archiveTrash'

const NOW = 2_000_000_000_000

function item(patch: Partial<Item> = {}): Item {
  return {
    id: 'a',
    type: 'text',
    title: 'Т',
    content: '',
    categoryId: null,
    tags: [],
    links: [],
    status: 'library',
    favorite: 0,
    source: 'manual',
    createdAt: 1,
    updatedAt: 5,
    ...patch,
  }
}

describe('перенос в новую корзину (бывший архив)', () => {
  it('запись прежней корзины → archive, срок от deletedAt, prevStatus — прежний статус', () => {
    const it1 = item({ status: 'inbox', deletedAt: NOW - 1000 })
    expect(migrateToArchiveTrash(it1, NOW)).toBe(true)
    expect(it1).toMatchObject({ status: 'archive', prevStatus: 'inbox', archivedAt: NOW - 1000, updatedAt: 5 })
    expect('deletedAt' in it1).toBe(false)
  })

  it('архивная запись из прежней корзины сохраняет свой prevStatus', () => {
    const it1 = item({ status: 'archive', prevStatus: 'inbox', deletedAt: NOW - 10 })
    migrateToArchiveTrash(it1, NOW)
    expect(it1).toMatchObject({ status: 'archive', prevStatus: 'inbox', archivedAt: NOW - 10 })
  })

  it('архив без отметки — отсчёт с момента переноса, а не задним числом', () => {
    const it1 = item({ status: 'archive', prevStatus: 'library' })
    expect(migrateToArchiveTrash(it1, NOW)).toBe(true)
    expect(it1.archivedAt).toBe(NOW)
  })

  it('мусорная или будущая отметка заменяется на now', () => {
    const a = item({ status: 'archive', archivedAt: NOW + 1 })
    migrateToArchiveTrash(a, NOW)
    expect(a.archivedAt).toBe(NOW)
    const b = item({ deletedAt: Number.NaN })
    migrateToArchiveTrash(b, NOW)
    expect(b).toMatchObject({ status: 'archive', archivedAt: NOW })
  })

  it('обычная запись не меняется; лишняя отметка вне корзины снимается', () => {
    const plain = item()
    expect(migrateToArchiveTrash(plain, NOW)).toBe(false)
    const stray = item({ archivedAt: NOW - 5 })
    expect(migrateToArchiveTrash(stray, NOW)).toBe(true)
    expect('archivedAt' in stray).toBe(false)
  })

  it('корректная запись корзины не меняется', () => {
    const ok = item({ status: 'archive', prevStatus: 'library', archivedAt: NOW - 5 })
    expect(migrateToArchiveTrash(ok, NOW)).toBe(false)
  })
})
