import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CatalogImage } from './CatalogImage'
import { CatalogGallery } from './CatalogGallery'
import { fixtureCredit, media } from '../../test/media'

afterEach(() => vi.unstubAllEnvs())

describe('Catalog Media presentation, independent of booking state', () => {
  it('reuses one labelled demo URL per owner type and prefers registered Media', () => {
    vi.stubEnv('VITE_DEMO_CATALOG_PHOTOS', 'true')
    const view = render(
      <>
        <CatalogImage image={null} label="객실 사진" demoFallback="room" />
        <CatalogImage image={null} label="객실 사진" demoFallback="room" />
        <CatalogGallery images={[]} label="숙소 사진" demoFallback="accommodation" />
      </>,
    )
    const rooms = screen.getAllByRole('img', { name: 'AI 생성 객실 예시 — 실제 사진 아님' })
    expect(rooms.map((image) => image.getAttribute('src'))).toEqual([
      '/__catalog-demo/demo-room.png',
      '/__catalog-demo/demo-room.png',
    ])
    expect(
      screen.getByRole('img', { name: 'AI 생성 숙소 예시 — 실제 사진 아님' }).getAttribute('src'),
    ).toBe('/__catalog-demo/demo-stay.png')
    expect(screen.getAllByText('데모 이미지')).toHaveLength(3)
    expect(screen.queryByRole('button')).toBeNull()

    view.rerender(<CatalogImage image={media(2)} label="객실 사진" demoFallback="room" />)
    expect(screen.getByRole('img').getAttribute('src')).toBe('/api/v1/media/2/content')
    expect(screen.queryByText('데모 이미지')).toBeNull()
    fireEvent.error(screen.getByRole('img'))
    expect(screen.getByText('사진을 불러오지 못했습니다.')).toBeTruthy()
    expect(screen.queryByText('데모 이미지')).toBeNull()
  })
  it('keeps non-opted-in and missing local demo images as the existing empty state', () => {
    vi.stubEnv('VITE_DEMO_CATALOG_PHOTOS', 'true')
    const view = render(<CatalogImage image={null} label="객실 사진" />)
    expect(screen.getByText('객실 사진 미제공')).toBeTruthy()
    view.rerender(<CatalogImage image={null} label="객실 사진" demoFallback="room" />)
    fireEvent.error(screen.getByRole('img'))
    expect(screen.getByText('객실 사진 미제공')).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
  })
  it('credits only the loaded image and makes source and license links accessible in full view', () => {
    const credits = { ...media(), attribution: fixtureCredit }
    render(<CatalogGallery images={[credits, media(2, 1)]} label="숙소 사진" />)
    const tile = screen.getByRole('button', { name: '숙소 사진 1번 크게 보기' })
    expect(within(tile).queryByText(/합성 테스트 작성자/)).toBeNull()
    fireEvent.load(within(tile).getByRole('img'))
    expect(within(tile).getByText(/합성 테스트 작성자 · CC BY 4.0/)).toBeTruthy()
    expect(within(tile).queryByRole('link')).toBeNull()
    fireEvent.click(tile)
    const dialog = screen.getByRole('dialog')
    fireEvent.load(within(dialog).getByRole('img'))
    expect(within(dialog).getByRole('link', { name: '원본 출처' }).getAttribute('href')).toBe(
      fixtureCredit.sourceUrl,
    )
    expect(within(dialog).getByRole('link', { name: '라이선스' }).getAttribute('href')).toBe(
      'https://creativecommons.org/licenses/by/4.0/',
    )
    fireEvent.error(within(dialog).getByRole('img'))
    expect(within(dialog).queryByRole('link')).toBeNull()
    expect(within(dialog).getByText('사진을 불러오지 못했습니다.')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '숙소 사진 2번 보기' }))
    fireEvent.load(within(dialog).getByRole('img'))
    expect(within(dialog).queryByText(/합성 테스트 작성자/)).toBeNull()
  })
  it('keeps source dimensions and lazy/priority policy, failure fallback and replacement identity', () => {
    const view = render(<CatalogImage image={media()} priority />)
    const image = screen.getByRole('img')
    expect(image.getAttribute('src')).toBe('/api/v1/media/1/content')
    expect(image.getAttribute('width')).toBe('1600')
    expect(image.getAttribute('height')).toBe('1000')
    expect(image.getAttribute('loading')).toBe('eager')
    expect(image.getAttribute('fetchpriority')).toBe('high')
    fireEvent.load(image)
    expect(image.parentElement?.getAttribute('data-state')).toBe('loaded')
    fireEvent.error(image)
    expect(screen.getByRole('status').textContent).toContain('불러오지 못했습니다')
    view.rerender(<CatalogImage image={media(2)} />)
    expect(screen.getByRole('img').getAttribute('src')).toContain('/2/content')
    expect(screen.getByRole('img').getAttribute('loading')).toBe('lazy')
    view.rerender(<CatalogImage image={null} label="객실 사진" />)
    expect(screen.getByText('객실 사진 미제공').closest('.catalog-image-empty')).toBeTruthy()
  })
  it('browses an ordered album without writes/selection; Escape restores focus and scroll lock', () => {
    render(<CatalogGallery images={[media(), media(2, 1)]} label="숙소 사진" />)
    const trigger = screen.getByRole('button', { name: '숙소 사진 2장 보기' })
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true')
    expect(document.body.style.overflow).toBe('hidden')
    const first = screen.getByRole('button', { name: '숙소 사진 1번 보기' })
    const second = screen.getByRole('button', { name: '숙소 사진 2번 보기' })
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(second)
    expect(second.getAttribute('aria-current')).toBe('true')
    expect(first.tabIndex).toBe(-1)
    fireEvent.keyDown(second, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(second)
    fireEvent.error(screen.getByRole('dialog').querySelector('img')!)
    expect(
      screen
        .getAllByRole('status')
        .map((e) => e.textContent)
        .join(' '),
    ).toContain('2 / 2')
    fireEvent.keyDown(second, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.body.style.overflow).toBe('')
    expect(document.activeElement).toBe(trigger)
    expect(screen.queryByRole('button', { name: /예약|선택/ })).toBeNull()
  })
  it('opens the clicked mosaic photo in album order and returns focus to that photo', () => {
    render(<CatalogGallery images={[media(), media(2, 1), media(3, 2)]} label="숙소 사진" />)
    const tile = screen.getByRole('button', { name: '숙소 사진 2번 크게 보기' })
    fireEvent.click(tile)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('status').textContent).toContain('2 / 3')
    expect(within(dialog).getByRole('img').getAttribute('src')).toContain('/2/content')
    const thumbnail = within(dialog).getByRole('button', { name: '숙소 사진 3번 보기' })
    fireEvent.click(thumbnail)
    expect(within(dialog).getByRole('status').textContent).toContain('3 / 3')
    expect(thumbnail.getAttribute('aria-current')).toBe('true')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(document.activeElement).toBe(tile)
    expect(document.body.style.overflow).toBe('')
  })
  it('keeps one-photo albums simple and supports deliberate horizontal touch gestures in multi-photo albums', () => {
    const view = render(<CatalogGallery inline images={[media()]} label="객실 사진" />)
    expect(screen.queryByRole('group', { name: '객실 사진 썸네일' })).toBeNull()
    view.rerender(<CatalogGallery inline images={[media(), media(2, 1)]} label="객실 사진" />)
    const stage = view.container.querySelector('.catalog-photo-swipe')!
    const gesture = (end: { clientX: number; clientY: number }) => {
      fireEvent.touchStart(stage, { touches: [{ clientX: 140, clientY: 110 }] })
      fireEvent.touchEnd(stage, { touches: [], changedTouches: [end] })
    }
    gesture({ clientX: 120, clientY: 220 })
    expect(screen.getByRole('status').textContent).toContain('1 / 2')
    gesture({ clientX: 45, clientY: 120 })
    expect(screen.getByRole('status').textContent).toContain('2 / 2')
    expect(screen.getByRole('button', { name: '객실 사진 2번 보기' }).tabIndex).toBe(0)
    gesture({ clientX: 260, clientY: 114 })
    expect(screen.getByRole('status').textContent).toContain('1 / 2')
  })
})
