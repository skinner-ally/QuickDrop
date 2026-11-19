import { beforeEach, describe, expect, it } from 'vitest'
import { db } from './db'
import { createItem, getFile, getItem, removeItemFile, replaceItemFile, restoreItemFile, setOcrText } from './repo'

beforeEach(async () => {
  await Promise.all([db.items.clear(), db.files.clear()])
})

const txt = (name: string, body = 'текст') => new File([body], name, { type: 'text/plain' })

async function fileItem(title = '') {
  return createItem({ type: 'file', title, content: 'заметка', file: txt('old.txt', 'старый'), tags: ['x'] })
}

describe('замена файла в записи', () => {
  it('новый файл, имя и размер; заметка, теги и заголовок остаются; прежний файл удалён', async () => {
    const item = await fileItem('Доступы')
    await setOcrText(item.id, 'распознано')
    const snap = await replaceItemFile(item.id, txt('new.txt', 'новый текст'))
    const after = (await getItem(item.id))!
    expect(after).toMatchObject({ type: 'file', title: 'Доступы', content: 'заметка', tags: ['x'], fileName: 'new.txt', fileSize: new Blob(['новый текст']).size })
    expect(after.fileId).not.toBe(item.fileId)
    expect(after.ocrText).toBeUndefined()
    expect(after.ocrAt).toBeUndefined()
    // Новое вложение само в ИИ не уходит: «Распознать» — кнопкой.
    expect(after.ocrAutoSkipAt).toBeTypeOf('number')
    expect(await getFile(item.fileId!)).toBeUndefined()
    expect((await getFile(after.fileId!))?.name).toBe('new.txt')
    expect(snap.file?.id).toBe(item.fileId)
    expect(await db.files.count()).toBe(1)
  })

  it('«Отменить» возвращает прежний файл и распознанный текст, новый файл удаляется', async () => {
    const item = await fileItem()
    await setOcrText(item.id, 'распознано')
    const snap = await replaceItemFile(item.id, txt('new.txt'))
    const replaced = (await getItem(item.id))!
    expect(await restoreItemFile(snap)).toBe(true)
    const back = (await getItem(item.id))!
    expect(back).toMatchObject({ fileId: item.fileId, fileName: 'old.txt', ocrText: 'распознано' })
    expect(await getFile(replaced.fileId!)).toBeUndefined()
    expect((await getFile(item.fileId!))?.name).toBe('old.txt')
    expect(await db.files.count()).toBe(1)
  })

  it('файл больше предела и запись без файла — понятная ошибка, ничего не меняется', async () => {
    const note = await createItem({ type: 'text', content: 'заметка' })
    await expect(replaceItemFile(note.id, txt('a.txt'))).rejects.toThrow('У записи нет файла')
    await expect(replaceItemFile('нет', txt('a.txt'))).rejects.toThrow('Запись не найдена')
    const item = await fileItem()
    const huge = txt('big.bin')
    Object.defineProperty(huge, 'size', { value: 101 * 1024 * 1024 })
    await expect(replaceItemFile(item.id, huge)).rejects.toThrow('100 МБ')
    expect((await getItem(item.id))?.fileId).toBe(item.fileId)
  })
})

describe('удаление файла из записи', () => {
  it('запись становится «Текстом», заголовок — прежнее имя файла, файл удалён', async () => {
    const item = await fileItem()
    await removeItemFile(item.id)
    const after = (await getItem(item.id))!
    expect(after).toMatchObject({ type: 'text', title: 'old.txt', content: 'заметка', tags: ['x'] })
    expect(after.fileId).toBeUndefined()
    expect(after.fileName).toBeUndefined()
    expect(await db.files.count()).toBe(0)
  })

  it('свой заголовок не заменяется', async () => {
    const item = await fileItem('Мой заголовок')
    await removeItemFile(item.id)
    expect((await getItem(item.id))?.title).toBe('Мой заголовок')
  })

  it('«Отменить» возвращает файл, тип и пустой заголовок; правленый с тех пор заголовок не трогается', async () => {
    const item = await fileItem()
    const snap = await removeItemFile(item.id)
    await restoreItemFile(snap)
    expect(await getItem(item.id)).toMatchObject({ type: 'file', title: '', fileId: item.fileId, fileName: 'old.txt' })
    expect(await db.files.count()).toBe(1)

    const snap2 = await removeItemFile(item.id)
    await db.items.update(item.id, { title: 'Переименовал' })
    await restoreItemFile(snap2)
    expect(await getItem(item.id)).toMatchObject({ type: 'file', title: 'Переименовал' })
  })

  it('отмена для удалённой записи — false', async () => {
    const item = await fileItem()
    const snap = await removeItemFile(item.id)
    await db.items.delete(item.id)
    expect(await restoreItemFile(snap)).toBe(false)
  })
})
