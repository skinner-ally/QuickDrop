import Dexie from 'dexie'
import { describe, expect, it } from 'vitest'
import { QuickDropDB } from './db'
import { takeLegacyGridUpgraded } from '@/lib/legacyGrid'
import type { Item } from '@/types'

function link(id: string, over: Partial<Item> = {}): Item {
  return {
    id,
    type: 'link',
    title: '',
    content: '',
    url: `https://${id}.example`,
    categoryId: null,
    tags: [],
    links: [],
    status: 'inbox',
    favorite: 0,
    source: 'manual',
    createdAt: 1,
    updatedAt: 1,
    ...over,
  }
}

describe('открытие базы', () => {
  it('прерванная прошлой сессией загрузка метаданных не висит вечно', async () => {
    const name = `quickdrop-open-${crypto.randomUUID()}`
    const first = new QuickDropDB(name)
    await first.items.bulkPut([
      link('a', { linkMeta: { status: 'pending' } }),
      link('b', { linkMeta: { status: 'pending', title: 'B', fetchedAt: 5 } }),
      link('c', { linkMeta: { status: 'ok', title: 'C' } }),
    ])
    first.close()

    // Новый запуск приложения.
    const next = new QuickDropDB(name)
    const byId = new Map((await next.items.toArray()).map((i) => [i.id, i]))
    expect(byId.get('a')!.linkMeta).toEqual({ status: 'failed' })
    expect(byId.get('b')!.linkMeta).toEqual({ status: 'ok', title: 'B', fetchedAt: 5 })
    expect(byId.get('c')!.linkMeta).toEqual({ status: 'ok', title: 'C' })
    // техническая починка, а не правка пользователя
    expect(byId.get('a')!.updatedAt).toBe(1)
    await next.delete()
  })

  it('база версии 2: положения нод переносятся на сетку 48, прежняя корзина — в нынешнюю', async () => {
    const name = `quickdrop-v2-${crypto.randomUUID()}`
    const v2 = new Dexie(name)
    // Схема — как в version(1) + version(2) класса QuickDropDB.
    v2.version(1).stores({
      items: 'id, type, status, favorite, categoryId, *tags, *links, createdAt, updatedAt, [status+createdAt]',
      files: 'id, itemId',
      categories: 'id, order',
      meta: 'key',
    })
    v2.version(2).stores({
      items:
        'id, type, status, favorite, categoryId, *tags, *links, createdAt, updatedAt, [status+createdAt], deletedAt',
      positions: 'id',
      searches: 'id, order',
    })
    const items = [link('a', { links: ['b'] }), link('b', { links: ['a'], deletedAt: 7 })]
    await v2.table('items').bulkPut(items)
    await v2.table('positions').bulkPut([
      { id: 'a', x: 64, y: -32 },
      { id: 'b', x: 0, y: 96 },
      // не на сетке (перетащено до привязки) и у самого предела координат
      { id: 'c', x: 17, y: -999_999 },
    ])
    v2.close()

    const next = new QuickDropDB(name)
    await next.open()
    expect(next.verno).toBe(4)
    // камеру графа после переноса один раз вписывают заново
    expect(takeLegacyGridUpgraded()).toBe(true)
    expect(takeLegacyGridUpgraded()).toBe(false)
    expect(await next.positions.orderBy('id').toArray()).toEqual([
      { id: 'a', x: 96, y: -48 },
      { id: 'b', x: 0, y: 144 },
      { id: 'c', x: 26, y: -1_000_000 },
    ])
    // v4: запись прежней корзины (deletedAt) теперь в корзине-архиве, срок идёт от удаления; связи и updatedAt — как были
    const b = link('b', { links: ['a'], status: 'archive', prevStatus: 'inbox', archivedAt: 7 })
    expect(await next.items.orderBy('id').toArray()).toEqual([items[0], b])
    expect(await next.items.where('deletedAt').above(0).count()).toBe(0)
    await next.delete()
  })

  it('база версии 1 открывается как нынешняя без потери данных', async () => {
    const name = `quickdrop-v1-${crypto.randomUUID()}`
    const items = [
      link('a', { tags: ['x'], links: ['b'], status: 'library', favorite: 1, createdAt: 10, updatedAt: 20 }),
      link('b', { links: ['a'], linkMeta: { status: 'ok', title: 'B' } }),
    ]

    // Схема — как в version(1) класса QuickDropDB.
    const v1 = new Dexie(name)
    v1.version(1).stores({
      items:
        'id, type, status, favorite, categoryId, *tags, *links, createdAt, updatedAt, [status+createdAt]',
      files: 'id, itemId',
      categories: 'id, order',
      meta: 'key',
    })
    await v1.table('items').bulkPut(items)
    await v1.table('meta').put({ key: 'theme', value: 'dark' })
    expect(v1.verno).toBe(1)
    v1.close()

    const next = new QuickDropDB(name)
    await next.open()
    expect(next.verno).toBe(4)
    expect(await next.items.orderBy('id').toArray()).toEqual(items)
    expect(await next.meta.get('theme')).toEqual({ key: 'theme', value: 'dark' })
    expect(await next.files.count()).toBe(0)
    expect(await next.categories.count()).toBe(0)
    expect(await next.positions.toArray()).toEqual([])
    expect(await next.searches.toArray()).toEqual([])

    // Индекс deletedAt (прежняя корзина) остаётся в схеме: записи без поля в него не попадают.
    expect(await next.items.where('deletedAt').above(0).count()).toBe(0)
    expect(await next.items.where('status').equals('archive').count()).toBe(0)

    await next.delete()
  })

  it('база версии 3 → 4: прежняя корзина и архив становятся корзиной с отметкой archivedAt', async () => {
    const name = `quickdrop-v3-${crypto.randomUUID()}`
    // Схема v3 совпадает со схемой v2 (v3 менял только данные).
    const v3 = new Dexie(name)
    v3.version(1).stores({
      items: 'id, type, status, favorite, categoryId, *tags, *links, createdAt, updatedAt, [status+createdAt]',
      files: 'id, itemId',
      categories: 'id, order',
      meta: 'key',
    })
    v3.version(2).stores({
      items:
        'id, type, status, favorite, categoryId, *tags, *links, createdAt, updatedAt, [status+createdAt], deletedAt',
      positions: 'id',
      searches: 'id, order',
    })
    v3.version(3).stores({})
    const items = [
      // удалённая из «Базы знаний»: в корзину, prevStatus — откуда, срок от удаления
      link('del-lib', { status: 'library', deletedAt: 1_000, updatedAt: 50 }),
      // удалённая из архива: уже archive, prevStatus архива сохраняется
      link('del-arch', { status: 'archive', prevStatus: 'inbox', deletedAt: 2_000, updatedAt: 60 }),
      // архив без отметки: отметка — момент обновления, а не «задним числом»
      link('arch', { status: 'archive', prevStatus: 'library', updatedAt: 70 }),
      // архив с исправной отметкой (не бывает до v4, но перенос не должен её трогать)
      link('arch-at', { status: 'archive', archivedAt: 3_000, updatedAt: 80 }),
      // вне корзины лишняя отметка снимается
      link('stray', { status: 'inbox', archivedAt: 4_000, updatedAt: 90 }),
      link('plain', { status: 'inbox', updatedAt: 100 }),
    ]
    await v3.table('items').bulkPut(items)
    await v3.table('positions').bulkPut([{ id: 'plain', x: 48, y: 96 }])
    v3.close()
    // флаг мог остаться от открытия базы v1 в соседнем тесте
    takeLegacyGridUpgraded()

    const before = Date.now()
    const next = new QuickDropDB(name)
    await next.open()
    const after = Date.now()
    expect(next.verno).toBe(4)
    const byId = new Map((await next.items.toArray()).map((i) => [i.id, i]))

    expect(byId.get('del-lib')).toEqual(
      link('del-lib', { status: 'archive', prevStatus: 'library', archivedAt: 1_000, updatedAt: 50 }),
    )
    expect(byId.get('del-arch')).toEqual(
      link('del-arch', { status: 'archive', prevStatus: 'inbox', archivedAt: 2_000, updatedAt: 60 }),
    )
    const arch = byId.get('arch')!
    expect(arch.status).toBe('archive')
    expect(arch.prevStatus).toBe('library')
    expect(arch.archivedAt).toBeGreaterThanOrEqual(before)
    expect(arch.archivedAt).toBeLessThanOrEqual(after)
    expect(byId.get('arch-at')).toEqual(link('arch-at', { status: 'archive', archivedAt: 3_000, updatedAt: 80 }))
    expect(byId.get('stray')).toEqual(link('stray', { updatedAt: 90 }))
    expect('archivedAt' in byId.get('stray')!).toBe(false)
    expect(byId.get('plain')).toEqual(items[5])

    // перенос данных, а не правка пользователя: updatedAt у всех прежний
    for (const it of items) expect(byId.get(it.id)!.updatedAt).toBe(it.updatedAt)
    // прежней корзины больше нет; положения v3 не переносятся повторно
    expect(await next.items.where('deletedAt').above(0).count()).toBe(0)
    expect(await next.items.where('status').equals('archive').primaryKeys()).toEqual(
      expect.arrayContaining(['del-lib', 'del-arch', 'arch', 'arch-at']),
    )
    expect(await next.positions.toArray()).toEqual([{ id: 'plain', x: 48, y: 96 }])
    expect(takeLegacyGridUpgraded()).toBe(false)
    await next.delete()
  })
})
