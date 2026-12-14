import * as searchLayers from '../../test/searchLayers'
import { fireEvent, render as renderUi, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { RoomAvailabilitySection } from './RoomAvailabilitySection'
import { room, roomPage } from '../../test/room'
import { mockDialog } from '../../test/dialog'

const render = (ui: ReactNode) => renderUi(ui, { wrapper: MemoryRouter })
mockDialog()

const submit = () => fireEvent.submit(screen.getByRole('form', { name: '객실 가용성 조건' }))
function dates() {
  searchLayers.editStayDate('숙박 체크인', '2030-01-01')
  searchLayers.editStayDate('숙박 체크아웃', '2030-01-03')
}
function mockApi() {
  const mock = vi.fn().mockImplementation((url: string) =>
    Promise.resolve(
      Response.json(
        url.includes('/prices/')
          ? {
              roomDailyPriceId: null,
              roomId: 3,
              stayDate: url.slice(-10),
              nightlyPrice: room.nightlyPrice,
              source: 'DEFAULT',
            }
          : roomPage(),
      ),
    ),
  )
  vi.stubGlobal('fetch', mock)
  return mock
}
describe('availability and selection lifecycle with real API client', () => {
  it('opens Booking only on explicit continue and shares one price read across that boundary', async () => {
    const mock = mockApi()
    render(<RoomAvailabilitySection accommodationId={7} />)
    dates()
    submit()
    const select = await screen.findByRole('button', { name: '스탠다드 선택' })
    const card = screen.getByRole('article')
    expect(card.contains(select)).toBe(true)
    expect(within(card).getByText('약 123,456')).toBeTruthy()
    expect(within(card).getByRole('button', { name: '스탠다드 상세 보기' })).toBeTruthy()
    expect(select.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    expect(select.getAttribute('aria-pressed')).toBe('false')
    expect(mock).toHaveBeenCalledOnce()
    select.focus()
    fireEvent.click(select)
    expect(document.activeElement).toBe(select)
    expect(select.getAttribute('aria-pressed')).toBe('true')
    await screen.findByText('총 예상 금액: 246,913.56')
    expect(screen.getByRole('article')).toBe(card)
    expect(screen.queryByRole('form', { name: '대표 투숙객 정보' })).toBeNull()
    const before = mock.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '선택 객실로 계속하기' }))
    expect(screen.getByRole('form', { name: '대표 투숙객 정보' })).toBeTruthy()
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: '머무름을 준비하세요' }),
    )
    expect(screen.getAllByText('총 예상 금액: 246,913.56')).toHaveLength(1)
    expect(mock).toHaveBeenCalledTimes(before)
    expect(screen.queryByRole('button', { name: '객실 선택 해제' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '객실 선택으로 돌아가기' }))
    expect(screen.getAllByText('총 예상 금액: 246,913.56')).toHaveLength(1)
    expect(mock).toHaveBeenCalledTimes(before)
    fireEvent.click(screen.getByRole('button', { name: '객실 선택 해제' }))
    expect(screen.queryByRole('form', { name: '대표 투숙객 정보' })).toBeNull()
    expect(screen.queryByText('총 예상 금액: 246,913.56')).toBeNull()
  })
  it('jumps to stay input before a query and to room results after apply without selecting or reading again', async () => {
    const mock = mockApi()
    const scroll = vi.fn()
    const previous = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scroll
    try {
      render(<RoomAvailabilitySection accommodationId={7} />)
      fireEvent.click(screen.getByRole('button', { name: '일정 입력' }))
      expect(document.activeElement?.id).toBe('availability-title')
      expect(scroll).toHaveBeenCalledWith({ block: 'start' })
      expect(mock).not.toHaveBeenCalled()
      dates()
      submit()
      await screen.findByRole('button', { name: '스탠다드 선택' })
      fireEvent.click(screen.getByRole('button', { name: '객실 확인' }))
      expect(document.activeElement?.id).toBe('room-list-title')
      expect(screen.queryByRole('status', { name: '선택한 객실' })).toBeNull()
      expect(mock).toHaveBeenCalledOnce()
    } finally {
      HTMLElement.prototype.scrollIntoView = previous
    }
  })
  it('preserves the nonzero availability page and stay on detail close; explicit detail selection uses the existing booking path and guest edits invalidate it', async () => {
    const mock = vi.fn((url: string) =>
      Promise.resolve(
        Response.json(
          url === '/api/v1/rooms/3'
            ? {
                ...room,
                metadata: {
                  description: null,
                  bedConfiguration: '퀸 1개',
                  areaSquareMeters: null,
                  view: null,
                },
              }
            : url.includes('/prices/')
              ? {
                  roomDailyPriceId: null,
                  roomId: 3,
                  stayDate: url.slice(-10),
                  nightlyPrice: room.nightlyPrice,
                  source: 'DEFAULT',
                }
              : roomPage({ page: 1, totalPages: 2, totalElements: 21, first: false }),
        ),
      ),
    )
    vi.stubGlobal('fetch', mock)
    render(
      <RoomAvailabilitySection
        accommodationId={7}
        initialContext={{
          stay: { checkInDate: '2030-01-01', checkOutDate: '2030-01-03', guestCount: 2 },
          roomPage: 1,
        }}
        onLoginRequired={() => {}}
      />,
    )
    const detailTrigger = await screen.findByRole('button', { name: '스탠다드 상세 보기' })
    expect(mock.mock.calls.map(([url]) => url)).toHaveLength(1)
    expect(screen.queryByText('퀸 1개')).toBeNull()
    fireEvent.click(detailTrigger)
    await screen.findByRole('button', { name: '이 객실 선택' })
    expect(screen.getByText('퀸 1개')).toBeTruthy()
    expect(mock.mock.calls.filter(([url]) => url.includes('/prices/'))).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: '객실 상세 닫기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('navigation', { name: '예약 가능 객실 페이지' }).textContent).toContain(
      '2 / 2',
    )
    expect(searchLayers.committedDateInput('숙박 체크인')).toHaveProperty('value', '2030-01-01')
    expect(screen.queryByRole('status', { name: '선택한 객실' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '스탠다드 상세 보기' }))
    fireEvent.click(await screen.findByRole('button', { name: '이 객실 선택' }))
    await screen.findByRole('button', { name: '예약하려면 로그인' })
    expect(screen.getByText('총 예상 금액: 246,913.56')).toBeTruthy()
    expect(mock.mock.calls.filter(([url]) => url === '/api/v1/rooms/3')).toHaveLength(2)
    expect(
      mock.mock.calls.filter(([url]) => url.includes('/prices/')).map(([url]) => url.slice(-10)),
    ).toEqual(['2030-01-01', '2030-01-02'])
    expect(mock.mock.calls.filter(([url]) => url.includes('/rooms/available?'))).toHaveLength(1)
    expect(mock.mock.calls[0][0]).toContain('page=1')
    searchLayers.stepGuests('숙박 인원', true)
    expect(screen.queryByRole('status', { name: '선택한 객실' })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it.each(['stepper', 'direct input'])(
    'clears selected room and price on guest %s and requires an explicit fresh query',
    async (edit) => {
      const mock = mockApi()
      render(<RoomAvailabilitySection accommodationId={7} />)
      dates()
      submit()
      fireEvent.click(await screen.findByRole('button', { name: '스탠다드 선택' }))
      await screen.findByText('총 예상 금액: 246,913.56')
      const calls = mock.mock.calls.length
      if (edit === 'stepper') searchLayers.stepGuests('숙박 인원', true)
      else searchLayers.setGuests('2', '숙박 인원')
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '숙박 인원 선택' }))
      expect(screen.queryByRole('status', { name: '선택한 객실' })).toBeNull()
      expect(screen.queryByText('총 예상 금액: 246,913.56')).toBeNull()
      expect(screen.queryByRole('button', { name: '스탠다드 선택' })).toBeNull()
      expect(
        screen.getByRole('complementary', { name: '선택한 객실 확인' }).textContent,
      ).not.toContain('총 예상 금액')
      expect(mock).toHaveBeenCalledTimes(calls)
      submit()
      await screen.findByRole('button', { name: '스탠다드 선택' })
      expect(mock.mock.calls.at(-1)![0]).toContain('guestCount=2')
    },
  )
  it('does not clamp guests to one room capacity and shows a server-filtered empty result above capacity', async () => {
    const mock = vi
      .fn()
      .mockImplementation((url: string) =>
        Promise.resolve(
          Response.json(
            Number(new URL(url, 'http://localhost').searchParams.get('guestCount')) > room.capacity
              ? roomPage({ content: [], totalElements: 0, totalPages: 0 })
              : roomPage(),
          ),
        ),
      )
    vi.stubGlobal('fetch', mock)
    render(<RoomAvailabilitySection accommodationId={7} />)
    dates()
    searchLayers.setGuests(String(room.capacity), '숙박 인원')
    submit()
    await screen.findByRole('button', { name: '스탠다드 선택' })
    expect(screen.getByText(`최대 ${room.capacity}명`)).toBeTruthy()
    searchLayers.stepGuests('숙박 인원', true)
    expect(searchLayers.committedGuestInput('숙박 인원')).toHaveProperty(
      'value',
      String(room.capacity + 1),
    )
    expect(mock).toHaveBeenCalledTimes(1)
    submit()
    await screen.findByText('선택한 조건에 예약 가능한 객실이 없습니다.')
    expect(screen.queryByRole('button', { name: '스탠다드 선택' })).toBeNull()
  })
  it.each(['', '0', '-1', '1.5', '2147483648'])(
    'rejects invalid guest draft %s without querying',
    (guestCount) => {
      const mock = mockApi()
      render(<RoomAvailabilitySection accommodationId={7} />)
      dates()
      searchLayers.setGuests(guestCount, '숙박 인원')
      expect(screen.getByRole('button', { name: '인원 적용' })).toHaveProperty('disabled', true)
      expect(screen.getByRole('spinbutton', { name: '숙박 인원' })).toHaveProperty(
        'value',
        guestCount,
      )
      expect(searchLayers.committedGuestInput('숙박 인원').value).toBe('1')
      expect(mock).not.toHaveBeenCalled()
    },
  )
  it('keeps selected rooms/prices during guest and calendar preview/cancel, then invalidates them on apply before a fresh GET', async () => {
    const mock = mockApi()
    render(<RoomAvailabilitySection accommodationId={7} />)
    dates()
    submit()
    fireEvent.click(await screen.findByRole('button', { name: '스탠다드 선택' }))
    await screen.findByText('총 예상 금액: 246,913.56')
    const calls = mock.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '숙박 인원 선택' }))
    fireEvent.click(screen.getByRole('button', { name: '숙박 인원 1명 늘리기' }))
    expect(screen.getByRole('status', { name: '선택한 객실' })).toBeTruthy()
    expect(screen.getByText('총 예상 금액: 246,913.56')).toBeTruthy()
    expect(mock).toHaveBeenCalledTimes(calls)
    fireEvent.click(screen.getByRole('button', { name: '인원 선택 취소' }))
    expect(searchLayers.committedGuestInput('숙박 인원').value).toBe('1')
    fireEvent.click(screen.getByRole('button', { name: '숙박 날짜 선택' }))
    fireEvent.click(screen.getByRole('button', { name: '2030-01-10' }))
    expect(screen.getByRole('status', { name: '선택한 객실' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '날짜 선택 취소' }))
    expect(screen.getByText('총 예상 금액: 246,913.56')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '숙박 날짜 선택' }))
    fireEvent.click(screen.getByRole('button', { name: '2030-01-10' }))
    fireEvent.click(screen.getByRole('button', { name: '날짜 적용' }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '숙박 날짜 선택' }))
    expect(screen.queryByRole('status', { name: '선택한 객실' })).toBeNull()
    expect(screen.queryByText('총 예상 금액: 246,913.56')).toBeNull()
    expect(mock).toHaveBeenCalledTimes(calls)
    expect(searchLayers.committedDateInput('숙박 체크아웃')).toHaveProperty('value', '2030-01-11')
    submit()
    await screen.findByRole('button', { name: '스탠다드 선택' })
    expect(mock.mock.calls.at(-1)![0]).toContain('checkInDate=2030-01-10&checkOutDate=2030-01-11')
    expect(
      within(screen.getByRole('form', { name: '객실 가용성 조건' })).queryByRole('region'),
    ).toBeNull()
  })
  it('only queries after valid submission and selects a backend-returned room', async () => {
    const mock = mockApi()
    render(<RoomAvailabilitySection accommodationId={7} />)
    expect(mock).not.toHaveBeenCalled()
    dates()
    submit()
    expect(screen.getByText('예약 가능한 객실을 확인하고 있습니다.')).toBeTruthy()
    await screen.findByRole('complementary', { name: '선택한 객실 확인' })
    expect(screen.getByText(/일정과 인원을 적용한 뒤 객실을 선택해 주세요/)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: '예약 요약' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: '스탠다드 선택' }))
    expect(
      within(screen.getByRole('complementary', { name: '선택한 객실 확인' })).getByRole('status', {
        name: '선택한 객실',
      }),
    ).toBeTruthy()
    expect(screen.getByRole('status', { name: '선택한 객실' }).textContent).toContain(
      '2030-01-01 → 2030-01-03',
    )
    expect(screen.getByRole('button', { name: '스탠다드 선택' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    await screen.findByText('총 예상 금액: 246,913.56')
    expect(screen.getByText('선택된 객실')).toBeTruthy()
    const callsBeforeReview = mock.mock.calls.length
    const review = screen.getByRole('link', { name: '선택한 객실 확인하기 ↓' })
    expect(review.getAttribute('href')).toBe('#room-selection-panel-title')
    expect(screen.getByRole('heading', { name: '선택한 객실 확인' }).tabIndex).toBe(-1)
    fireEvent.click(review)
    expect(mock).toHaveBeenCalledTimes(callsBeforeReview)
    expect(
      screen
        .getByRole('button', { name: '스탠다드 선택' })
        .closest('article')
        ?.classList.contains('catalog-room-card-selected'),
    ).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '객실 선택 해제' }))
    expect(screen.queryByRole('status', { name: '선택한 객실' })).toBeNull()
    expect(screen.queryByText('선택된 객실')).toBeNull()
    expect(screen.queryByRole('link', { name: '선택한 객실 확인하기 ↓' })).toBeNull()
    expect(screen.getByRole('button', { name: '스탠다드 선택' }).getAttribute('aria-pressed')).toBe(
      'false',
    )
  })
  it('blocks same/reversed dates without API calls', () => {
    const mock = mockApi()
    render(<RoomAvailabilitySection accommodationId={7} />)
    dates()
    searchLayers.editStayDate('숙박 체크아웃', '2030-01-01')
    expect(screen.getByRole('button', { name: '날짜 적용' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('alert').textContent).toContain('늦은 날짜')
    expect(mock).not.toHaveBeenCalled()
  })
  it.each(['숙박 체크인', '숙박 체크아웃', '숙박 인원'])(
    'immediately clears selection/results when %s changes, even before submission',
    async (label) => {
      mockApi()
      render(<RoomAvailabilitySection accommodationId={7} />)
      dates()
      submit()
      fireEvent.click(await screen.findByRole('button', { name: '스탠다드 선택' }))
      if (label === '숙박 인원') searchLayers.setGuests('2', label)
      else searchLayers.editStayDate(label, '2030-01-02')
      expect(screen.queryByRole('status', { name: '선택한 객실' })).toBeNull()
      expect(screen.queryByText('선택된 객실')).toBeNull()
      expect(screen.queryByRole('button', { name: '스탠다드 선택' })).toBeNull()
    },
  )
  it('resets dates, response and selection when accommodation changes', async () => {
    mockApi()
    const view = render(<RoomAvailabilitySection accommodationId={7} />)
    dates()
    submit()
    fireEvent.click(await screen.findByRole('button', { name: '스탠다드 선택' }))
    view.rerender(<RoomAvailabilitySection accommodationId={8} />)
    expect((searchLayers.committedDateInput('숙박 체크인') as HTMLInputElement).value).toBe('')
    expect(screen.queryByRole('status', { name: '선택한 객실' })).toBeNull()
  })
  it('clears selection on re-query and room pagination', async () => {
    const mock = mockApi()
    mock.mockImplementation((url: string) =>
      Promise.resolve(
        Response.json(
          url.includes('/prices/')
            ? {
                roomDailyPriceId: null,
                roomId: 3,
                stayDate: url.slice(-10),
                nightlyPrice: room.nightlyPrice,
                source: 'DEFAULT',
              }
            : roomPage({
                page: Number(new URL(url, 'http://localhost').searchParams.get('page')),
                totalPages: 2,
                last: false,
              }),
        ),
      ),
    )
    render(<RoomAvailabilitySection accommodationId={7} />)
    dates()
    submit()
    fireEvent.click(await screen.findByRole('button', { name: '스탠다드 선택' }))
    submit()
    expect(screen.queryByRole('status', { name: '선택한 객실' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: '스탠다드 선택' }))
    fireEvent.click(screen.getByRole('button', { name: '다음 가용 객실' }))
    await screen.findByRole('button', { name: '스탠다드 선택' })
    expect(screen.queryByRole('status', { name: '선택한 객실' })).toBeNull()
    expect(mock.mock.calls.at(-1)![0]).toContain('page=1')
  })
  it('shows empty availability without selecting the ordinary room list', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json(roomPage({ content: [], totalElements: 0, totalPages: 0 })),
        ),
    )
    render(<RoomAvailabilitySection accommodationId={7} />)
    dates()
    submit()
    await screen.findByText('선택한 조건에 예약 가능한 객실이 없습니다.')
    expect(screen.queryByRole('button', { name: '스탠다드 선택' })).toBeNull()
  })
  it('does not reuse rooms after a failed query and supports retry', async () => {
    const mock = mockApi()
    mock.mockRejectedValueOnce(new TypeError('offline'))
    render(<RoomAvailabilitySection accommodationId={7} />)
    dates()
    submit()
    await screen.findByRole('alert')
    expect(screen.queryByRole('status', { name: '선택한 객실' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    await screen.findByRole('button', { name: '스탠다드 선택' })
  })
  it.each(['direct input', 'calendar apply', 'guest stepper', 'guest direct input'])(
    'ignores old availability responses after %s',
    async (edit) => {
      let resolveOld!: (response: Response) => void
      const mock = mockApi()
      mock
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolveOld = resolve
            }),
        )
        .mockResolvedValueOnce(
          Response.json(roomPage({ content: [{ ...room, roomId: 4, name: '새 객실' }] })),
        )
      render(<RoomAvailabilitySection accommodationId={7} />)
      dates()
      submit()
      if (edit === 'direct input') {
        searchLayers.editStayDate('숙박 체크아웃', '2030-01-04')
      } else if (edit === 'calendar apply') {
        fireEvent.click(screen.getByRole('button', { name: '숙박 날짜 선택' }))
        fireEvent.click(screen.getByRole('button', { name: '체크아웃 선택' }))
        fireEvent.click(screen.getByRole('button', { name: '2030-01-04' }))
        fireEvent.click(screen.getByRole('button', { name: '날짜 적용' }))
      } else if (edit === 'guest stepper') {
        searchLayers.stepGuests('숙박 인원', true)
      } else {
        searchLayers.setGuests('2', '숙박 인원')
      }
      submit()
      await screen.findByRole('button', { name: '새 객실 선택' })
      resolveOld(Response.json(roomPage()))
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: '스탠다드 선택' })).toBeNull(),
      )
    },
  )
})
