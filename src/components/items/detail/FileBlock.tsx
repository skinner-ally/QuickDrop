import { useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { actDownload, actRemoveFile, actReplaceFile } from '@/lib/actions'
import { formatBytes } from '@/lib/itemTitle'
import type { Item } from '@/types'
import { FilePreview } from '../FilePreview'
import { useImageUrl } from '../safeFileUrl'

function Lightbox({ item, open, onOpenChange }: { item: Item; open: boolean; onOpenChange: (o: boolean) => void }) {
  const url = useImageUrl(open ? item.fileId : undefined, 'full')
  const name = item.fileName || item.title || 'Изображение'
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-skin="none" className="top-0 left-0 flex h-dvh max-h-none w-screen max-w-none translate-x-0 translate-y-0 items-center justify-center rounded-none bg-black/90 p-4 text-white ring-0 sm:max-w-none">
        <DialogTitle className="sr-only">{name}</DialogTitle>
        <DialogDescription className="sr-only">Просмотр изображения</DialogDescription>
        {url && (
          <img
            src={url}
            alt={name}
            draggable={false}
            onClick={() => onOpenChange(false)}
            className="max-h-full max-w-full cursor-zoom-out object-contain"
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

/**
 * Файл или изображение: предпросмотр, сведения и скачивание; «Заменить» (выбор файла) и «Убрать файл» — с «Отменить».
 * Перетаскивания на блок нет: на весь экран при этом висит «Отпустите, чтобы добавить», и брошенный ради новой записи
 * файл молча заменял бы вложение. readOnly — запись из старой корзины: только просмотр и скачивание.
 */
export function FileBlock({ item, readOnly = false }: { item: Item; readOnly?: boolean }) {
  const [zoom, setZoom] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const isImage = item.type === 'image'
  const info = [
    item.fileName,
    item.fileSize !== undefined ? formatBytes(item.fileSize) : undefined,
    item.mimeType,
  ].filter(Boolean)

  const replace = (file: File | undefined) => {
    if (file) void actReplaceFile(item, file)
  }
  return (
    <div className="flex flex-col gap-2">
      {isImage ? (
        <button
          type="button"
          onClick={() => setZoom(true)}
          aria-label="Открыть изображение на весь экран"
          className="block w-full cursor-zoom-in rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <FilePreview item={item} variant="full" />
        </button>
      ) : (
        <FilePreview item={item} variant="full" />
      )}
      {isImage && <Lightbox item={item} open={zoom} onOpenChange={setZoom} />}
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-40 truncate text-xs text-muted-foreground">
          {isImage ? info.join(' · ') : item.mimeType}
        </div>
        {!readOnly && (
          <>
            <input
              ref={input}
              type="file"
              className="hidden"
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                replace(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <Button variant="ghost" size="sm" className="pointer-coarse:h-9" onClick={() => input.current?.click()}>
              <Icon name="upload" className="size-4" />
              Заменить
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="hover:text-destructive pointer-coarse:h-9"
              onClick={() => void actRemoveFile(item)}
            >
              <Icon name="x" className="size-4" />
              Убрать файл
            </Button>
          </>
        )}
        {isImage && (
          <Button variant="outline" size="sm" className="pointer-coarse:h-9" onClick={() => void actDownload(item)}>
            <Icon name="download" className="size-4" />
            Скачать
          </Button>
        )}
      </div>
    </div>
  )
}
