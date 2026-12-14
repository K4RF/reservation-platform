import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { MediaResponse } from '../../api/media'
import { CatalogImage } from './CatalogImage'
import { SearchLayer } from '../room/SearchLayer'
import type { DemoCatalogPhotoKind } from '../../utils/demoCatalogPhotos'
import { ActionIcon } from '../ui/ActionIcon'

export function CatalogGallery({
  images,
  label,
  inline = false,
  demoFallback,
}: {
  images: MediaResponse[]
  label: string
  inline?: boolean
  demoFallback?: DemoCatalogPhotoKind
}) {
  // Never carry a previous owner's selection/draft into a new album or replaced URL.
  return (
    <Gallery
      key={images.map((image) => image.url).join(',')}
      images={images}
      label={label}
      inline={inline}
      demoFallback={demoFallback}
    />
  )
}
function Gallery({
  images,
  label,
  inline,
  demoFallback,
}: {
  images: MediaResponse[]
  label: string
  inline: boolean
  demoFallback?: DemoCatalogPhotoKind
}) {
  const [open, setOpen] = useState(false)
  const [startIndex, setStartIndex] = useState(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const close = useCallback(() => setOpen(false), [])
  if (!images.length)
    return (
      <CatalogImage
        image={null}
        label={label}
        demoFallback={demoFallback}
        priority
        className="catalog-gallery-placeholder"
      />
    )
  if (inline) return <PhotoBrowser images={images} label={label} />
  return (
    <section className="catalog-gallery" aria-label={`${label} Gallery`}>
      <div
        className={`catalog-gallery-mosaic${images.length === 1 ? ' catalog-gallery-single' : ''}`}
      >
        {images.slice(0, 3).map((image, index) => (
          <button
            key={image.mediaId}
            type="button"
            className="catalog-gallery-tile"
            aria-label={`${label} ${index + 1}번 크게 보기`}
            aria-haspopup="dialog"
            onClick={(event) => {
              trigger.current = event.currentTarget
              setStartIndex(index)
              setOpen(true)
            }}
          >
            <CatalogImage image={image} priority={index === 0} />
          </button>
        ))}
      </div>
      <button
        ref={trigger}
        type="button"
        className="catalog-gallery-open"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(event) => {
          trigger.current = event.currentTarget
          setStartIndex(0)
          setOpen(true)
        }}
      >
        <ActionIcon name="photos" />
        {label} {images.length}장 보기
      </button>
      {open && (
        <SearchLayer id={id} title={`${label} 전체 보기`} anchor={trigger} onClose={close}>
          <PhotoBrowser images={images} label={label} initialIndex={startIndex} />
        </SearchLayer>
      )}
    </section>
  )
}
function PhotoBrowser({
  images,
  label,
  initialIndex = 0,
}: {
  images: MediaResponse[]
  label: string
  initialIndex?: number
}) {
  const [index, setIndex] = useState(initialIndex)
  const strip = useRef<HTMLDivElement>(null)
  const thumbnails = useRef<Array<HTMLButtonElement | null>>([])
  const touch = useRef<{ x: number; y: number } | null>(null)
  const helpId = useId()
  const multiple = images.length > 1
  useEffect(() => {
    const container = strip.current
    const active = thumbnails.current[index]
    if (!container || !active) return
    // Reveal the active thumbnail horizontally without moving the page or dialog.
    const viewport = container.getBoundingClientRect()
    const button = active.getBoundingClientRect()
    if (button.left < viewport.left || button.right > viewport.right) {
      container.scrollLeft += (button.left + button.right - viewport.left - viewport.right) / 2
    }
  }, [index])
  function thumbnailKey(event: KeyboardEvent<HTMLButtonElement>, position: number) {
    let target: number
    switch (event.key) {
      case 'ArrowLeft':
        target = Math.max(0, position - 1)
        break
      case 'ArrowRight':
        target = Math.min(images.length - 1, position + 1)
        break
      case 'Home':
        target = 0
        break
      case 'End':
        target = images.length - 1
        break
      default:
        return
    }
    event.preventDefault()
    setIndex(target)
    thumbnails.current[target]?.focus({ preventScroll: true })
  }
  const current = images[index]
  return (
    <div className="catalog-photo-browser" role="region" aria-label={`${label} 탐색`}>
      <div
        className={multiple ? 'catalog-photo-swipe' : undefined}
        onTouchStart={(event) => {
          const start = event.touches[0]
          touch.current =
            multiple && event.touches.length === 1 ? { x: start.clientX, y: start.clientY } : null
        }}
        onTouchCancel={() => {
          touch.current = null
        }}
        onTouchEnd={(event) => {
          const start = touch.current
          const end = event.changedTouches[0]
          touch.current = null
          if (!start || !end || event.touches.length !== 0) return
          const dx = end.clientX - start.x
          const dy = end.clientY - start.y
          if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy) * 1.4) return
          setIndex((current) =>
            Math.max(0, Math.min(images.length - 1, current + (dx < 0 ? 1 : -1))),
          )
        }}
      >
        <CatalogImage image={current} priority className="catalog-photo-full" creditLinks />
      </div>
      <p className="catalog-photo-caption" role="status">
        <span className="catalog-photo-count">
          {index + 1} / {images.length}
        </span>
        <span>{current.altText}</span>
      </p>
      {multiple && (
        <>
          <p className="sr-only" id={helpId}>
            썸네일을 누르거나, 썸네일에 포커스를 둔 뒤 좌우 방향키로 사진을 고르세요.
          </p>
          <div
            className="catalog-photo-thumbs"
            ref={strip}
            role="group"
            aria-label={`${label} 썸네일`}
            aria-describedby={helpId}
          >
            {images.map((image, position) => (
              <button
                key={image.mediaId}
                ref={(element) => {
                  thumbnails.current[position] = element
                }}
                className="catalog-photo-thumb"
                type="button"
                aria-label={`${label} ${position + 1}번 보기`}
                aria-current={position === index ? 'true' : undefined}
                tabIndex={position === index ? 0 : -1}
                onClick={() => setIndex(position)}
                onKeyDown={(event) => thumbnailKey(event, position)}
              >
                <div aria-hidden="true">
                  <CatalogImage image={image} className="catalog-photo-thumb-image" />
                  <span className="catalog-photo-thumb-number">{position + 1}</span>
                </div>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
