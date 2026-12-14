import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RoomResponse } from '../../api/room'
import { room } from '../../test/room'
import { media } from '../../test/media'
import { mockDialog } from '../../test/dialog'
import { RoomCard } from './RoomCard'

mockDialog()
const stay = { checkInDate: '2030-01-01', checkOutDate: '2030-01-03', guestCount: 2 }
const path =
  '/accommodations/7?checkInDate=2030-01-01&checkOutDate=2030-01-03&guestCount=2&search=city%3D서울'
const metadata = {
  description: '창가의 독서 공간\n' + '<b>일반 텍스트</b>'.repeat(60),
  bedConfiguration: '퀸 1개, 싱글 1개',
  areaSquareMeters: 28.55,
  view: '정원',
}

function Harness({
  available = false,
  scope = 'catalog:7:0',
  current = room,
}: {
  available?: boolean
  scope?: string
  current?: RoomResponse
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const [chosen, setChosen] = useState<number | null>(null)
  return (
    <>
      <output data-testid="path">{location.pathname + location.search}</output>
      <output data-testid="state">{JSON.stringify(location.state)}</output>
      <output data-testid="selection">{chosen ?? 'none'}</output>
      <button onClick={() => navigate(-1)}>뒤로</button>
      <button onClick={() => navigate(1)}>앞으로</button>
      <button onClick={() => navigate('/other')}>다른 페이지</button>
      {location.pathname !== '/other' && (
        <>
          <h2 id="room-list-title" tabIndex={-1}>
            객실 정보
          </h2>
          <RoomCard
            key={scope}
            room={current}
            detail={{
              scope,
              fallbackId: 'room-list-title',
              ...(available ? { request: stay, onSelect: (next) => setChosen(next.roomId) } : {}),
            }}
          />
        </>
      )}
    </>
  )
}
function view(props: Parameters<typeof Harness>[0] = {}) {
  return render(<Harness {...props} />, {
    wrapper: ({ children }) => (
      <MemoryRouter
        initialEntries={[
          '/accommodations',
          {
            pathname: '/accommodations/7',
            search: path.slice(path.indexOf('?')),
            state: { keep: 'ok' },
          },
        ]}
      >
        {children}
      </MemoryRouter>
    ),
  })
}
function mockResponse(value: unknown = room, status = 200) {
  const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json(value, { status })))
  vi.stubGlobal('fetch', fetch)
  return fetch
}
function open() {
  const button = screen.getByRole('button', { name: `${room.name} 상세 보기` })
  fireEvent.click(button)
  return button
}
afterEach(() => {
  document.body.style.overflow = ''
  document.documentElement.style.overflow = ''
})

describe('public room detail and history boundary', () => {
  it('renders fresh Media inside the existing dialog, and a photo failure never selects or invalidates a verified room', async () => {
    const images = [media(), media(2, 1)]
    const fetch = mockResponse({ ...room, representativeImage: images[0], images, metadata })
    view({ available: true })
    open()
    const thumbnail = await screen.findByRole('button', { name: '객실 사진 2번 보기' })
    const dialog = screen.getByRole('dialog')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.click(thumbnail)
    fireEvent.error(within(dialog).getByRole('img'))
    const info = within(dialog).getByRole('region', { name: '객실 소개' })
    expect(info.textContent).toContain(metadata.description)
    expect(info.querySelector('b')).toBeNull()
    for (const value of ['퀸 1개, 싱글 1개', '28.55 ㎡', '정원']) {
      expect(within(info).getByText(value)).toBeTruthy()
    }
    expect(within(dialog).getByRole('button', { name: '이 객실 선택' })).toHaveProperty(
      'disabled',
      false,
    )
    expect(screen.getByTestId('selection').textContent).toBe('none')
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0][1].method).toBe('GET')
  })
  it('loads only on open and shows guest-facing facts without exposing IDs or inventing media/currency', async () => {
    const fetch = mockResponse()
    view()
    expect(fetch).not.toHaveBeenCalled()
    open()
    const dialog = screen.getByRole('dialog', { name: room.name })
    expect(within(dialog).getByRole('heading', { name: room.name, level: 2 })).toBeTruthy()
    await within(dialog).findByText('기본 1박 가격')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][0]).toBe('/api/v1/rooms/3')
    expect(fetch.mock.calls[0][1].method).toBe('GET')
    expect(new Headers(fetch.mock.calls[0][1].headers).has('Authorization')).toBe(false)
    expect(within(dialog).getByText('수용 인원')).toBeTruthy()
    expect(within(dialog).queryByText('객실 ID')).toBeNull()
    expect(within(dialog).queryByText('숙소 ID')).toBeNull()
    expect(within(dialog).queryByText('운영 중')).toBeNull()
    expect(within(dialog).getByText('약 123,456')).toBeTruthy()
    expect(within(dialog).queryByRole('region', { name: '객실 소개' })).toBeNull()
    expect(within(dialog).queryByRole('img')).toBeNull()
    expect(within(dialog).getByText('객실 사진 미제공')).toBeTruthy()
    expect(dialog.querySelector('img')).toBeNull()
    expect(
      within(dialog).getByText('객실 사진 미제공').closest('.catalog-image-empty'),
    ).toBeTruthy()
    expect(within(dialog).queryByText(/KRW|₩|\d[\d,.]*\s?원/)).toBeNull()
    expect(within(dialog).queryByRole('button', { name: '이 객실 선택' })).toBeNull()
    expect(screen.getByTestId('path').textContent).toBe(path)
    const state = JSON.parse(screen.getByTestId('state').textContent!)
    expect(state).toEqual({
      keep: 'ok',
      roomDetail: { scope: 'catalog:7:0', roomId: 3, accommodationId: 7 },
    })
    expect(screen.getByTestId('selection').textContent).toBe('none')
  })
  it('shows just the provided field of partial metadata and never creates a selection in catalog mode', async () => {
    const fetch = mockResponse({
      ...room,
      metadata: { description: null, bedConfiguration: null, areaSquareMeters: 0.01, view: ' ' },
    })
    view()
    expect(fetch).not.toHaveBeenCalled()
    open()
    const info = await screen.findByRole('region', { name: '객실 소개' })
    expect(within(info).getByText('0.01 ㎡')).toBeTruthy()
    expect(within(info).queryByText('침대 구성')).toBeNull()
    expect(within(info).queryByText('전망')).toBeNull()
    expect(screen.queryByRole('button', { name: '이 객실 선택' })).toBeNull()
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('focuses close, locks scrolling, restores the trigger/position and preserves pre-existing overflow on close', async () => {
    mockResponse()
    document.body.style.overflow = 'clip'
    document.documentElement.style.overflow = 'auto'
    vi.spyOn(window, 'scrollY', 'get').mockReturnValueOnce(620)
    view()
    const trigger = open()
    const close = screen.getByRole('button', { name: '객실 상세 닫기' })
    expect(document.activeElement).toBe(close)
    expect(close.textContent).toBe('')
    expect(close.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    expect(document.body.style.overflow).toBe('hidden')
    fireEvent.click(close)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(trigger)
    expect(window.scrollTo).toHaveBeenCalledWith({ left: 0, top: 620, behavior: 'instant' })
    expect(document.body.style.overflow).toBe('clip')
    expect(document.documentElement.style.overflow).toBe('auto')
    expect(screen.getByTestId('path').textContent).toBe(path)
    expect(screen.getByTestId('state').textContent).toBe('{"keep":"ok"}')
  })
  it('Back closes only the detail, Forward reloads it and Escape cancellation closes without selecting', async () => {
    const fetch = mockResponse()
    view({ available: true })
    open()
    await screen.findByRole('button', { name: '이 객실 선택' })
    fireEvent.click(screen.getByRole('button', { name: '뒤로' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByTestId('path').textContent).toBe(path)
    fireEvent.click(screen.getByRole('button', { name: '앞으로' }))
    await screen.findByRole('button', { name: '이 객실 선택' })
    expect(fetch).toHaveBeenCalledTimes(2)
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByTestId('selection').textContent).toBe('none')
  })
  it('wraps Tab/Shift+Tab between enabled dialog actions without moving focus to the background', async () => {
    mockResponse({ ...room, metadata })
    view({ available: true })
    open()
    const select = await screen.findByRole('button', { name: '이 객실 선택' })
    const close = screen.getByRole('button', { name: '객실 상세 닫기' })
    close.focus()
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(select)
    fireEvent.keyDown(select, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
  })
  it('wraps to the active photo control instead of a thumbnail outside the Tab order', async () => {
    const images = [media(), media(2, 1)]
    mockResponse({ ...room, representativeImage: images[0], images })
    view()
    open()
    const first = await screen.findByRole('button', { name: '객실 사진 1번 보기' })
    const second = screen.getByRole('button', { name: '객실 사진 2번 보기' })
    const close = screen.getByRole('button', { name: '객실 상세 닫기' })
    expect(second.tabIndex).toBe(-1)
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
  })
  it('selects only on explicit action from a verified available result; close and Forward do not replay selection', async () => {
    mockResponse()
    view({ available: true })
    open()
    const select = await screen.findByRole('button', { name: '이 객실 선택' })
    expect(screen.getByTestId('selection').textContent).toBe('none')
    fireEvent.click(select)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByTestId('selection').textContent).toBe('3')
    fireEvent.click(screen.getByRole('button', { name: '앞으로' }))
    await screen.findByRole('button', { name: '이 객실 선택' })
    fireEvent.click(screen.getByRole('button', { name: '객실 상세 닫기' }))
    expect(screen.getByTestId('selection').textContent).toBe('3')
  })
  it.each([{ roomId: 9 }, { accommodationId: 8 }, { capacity: 0 }, { nightlyPrice: -1 }])(
    'rejects invalid detail/identity %j without enabling selection',
    async (override) => {
      mockResponse({ ...room, metadata, ...override })
      view({ available: true })
      open()
      const dialog = screen.getByRole('dialog')
      await within(dialog).findByRole('alert')
      expect(within(dialog).queryByRole('button', { name: '이 객실 선택' })).toBeNull()
      expect(within(dialog).queryByText('약 123,456')).toBeNull()
    },
  )
  it.each([
    { status: 'INACTIVE' },
    { capacity: 1 },
    { nightlyPrice: 10 },
    { name: '변경됨' },
    { amenities: [] },
  ])('keeps catalog information readable but disables stale selection %j', async (override) => {
    mockResponse({ ...room, ...override })
    view({ available: true })
    open()
    expect(await screen.findByRole('button', { name: '이 객실 선택' })).toHaveProperty(
      'disabled',
      true,
    )
    expect(screen.getByText(/닫고 가용성을 다시 조회하세요/)).toBeTruthy()
  })
  it.each([404, 500])('shows HTTP %s recovery and retries only the detail GET', async (status) => {
    const fetch = mockResponse({ status, code: 'ROOM_001', message: '오류' }, status)
    view({ available: true })
    open()
    const dialog = screen.getByRole('dialog')
    await within(dialog).findByRole('alert')
    if (status === 404) expect(within(dialog).getByText(/객실을 찾을 수 없습니다/)).toBeTruthy()
    fetch.mockResolvedValue(Response.json(room))
    fireEvent.click(within(dialog).getByRole('button', { name: '다시 시도' }))
    expect(await within(dialog).findByRole('button', { name: '이 객실 선택' })).toHaveProperty(
      'disabled',
      false,
    )
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('selection').textContent).toBe('none')
  })
  it('aborts a loading request on close and ignores a response arriving after it', async () => {
    let resolve!: (response: Response) => void
    const fetch = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((done) => {
          resolve = done
        }),
    )
    vi.stubGlobal('fetch', fetch)
    view({ available: true })
    open()
    expect(screen.getByText('객실 상세를 불러오고 있습니다.')).toBeTruthy()
    const signal: AbortSignal = fetch.mock.calls[0][1].signal
    fireEvent.click(screen.getByRole('button', { name: '객실 상세 닫기' }))
    expect(signal.aborted).toBe(true)
    await act(async () => {
      resolve(Response.json(room))
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('selection').textContent).toBe('none')
  })
  it('unmounts on scope or route change without restoring an old scroll position or selection', async () => {
    mockResponse()
    const result = view({ available: true })
    open()
    await screen.findByRole('button', { name: '이 객실 선택' })
    vi.mocked(window.scrollTo).mockClear()
    result.rerender(<Harness available scope="available:7:new-stay:0" />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(window.scrollTo).not.toHaveBeenCalled()
    expect(document.body.style.overflow).toBe('')
    fireEvent.click(screen.getByRole('button', { name: `${room.name} 상세 보기` }))
    await screen.findByRole('button', { name: '이 객실 선택' })
    vi.mocked(window.scrollTo).mockClear()
    fireEvent.click(screen.getByRole('button', { name: '다른 페이지' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(window.scrollTo).not.toHaveBeenCalled()
    expect(screen.getByTestId('selection').textContent).toBe('none')
  })
})
