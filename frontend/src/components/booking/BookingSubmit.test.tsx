import { act, fireEvent, render as renderUi, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { BookingSubmit } from './BookingSubmit'
import { bookingRequest, reservationResult } from '../../test/reservation'
import { bookingFailure } from './bookingFailure'
import { ApiError } from '../../api/errors'

const render = (ui: ReactNode) => renderUi(ui, { wrapper: MemoryRouter })

describe('booking submission', () => {
  it('blocks rapid repeated clicks and locks success after one POST', async () => {
    let resolve!: (value: Response) => void
    const mock = vi.fn(
      () =>
        new Promise<Response>((next) => {
          resolve = next
        }),
    )
    vi.stubGlobal('fetch', mock)
    const onComplete = vi.fn()
    render(<BookingSubmit request={bookingRequest} onComplete={onComplete} onEdit={vi.fn()} />)
    const button = screen.getByRole('button', { name: '예약 생성' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(button.classList.contains('primary-action')).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(
      (screen.getByRole('button', { name: '투숙객 정보 수정' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    await waitFor(() => expect(mock).toHaveBeenCalledTimes(1))
    await act(async () => {
      resolve(Response.json(reservationResult, { status: 201 }))
    })
    expect(onComplete).toHaveBeenCalledExactlyOnceWith(42)
    expect(screen.queryByRole('button', { name: '예약 생성' })).toBeNull()
  })
  it('keeps explicit retry for a definite field validation rejection', async () => {
    const status = 400
    const code = 'COMMON_001'
    const mock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          {
            status,
            code,
            message: 'Backend 도메인 오류',
            errors: [{ field: 'representativeGuest.email', message: '형식 오류' }],
          },
          { status },
        ),
      )
      .mockResolvedValue(Response.json(reservationResult))
    vi.stubGlobal('fetch', mock)
    render(<BookingSubmit request={bookingRequest} onEdit={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '예약 생성' }))
    await screen.findByRole('alert')
    expect(mock).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '예약 생성 다시 시도' }))
    expect(
      (await screen.findByRole('link', { name: '저장된 예약 확인' })).getAttribute('href'),
    ).toBe('/reservations/42')
    expect(mock).toHaveBeenCalledTimes(2)
    const key = new Headers(mock.mock.calls[0][1]?.headers).get('Idempotency-Key')
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(new Headers(mock.mock.calls[1][1]?.headers).get('Idempotency-Key')).toBe(key)
  })
  it('does not resend after network ambiguity', async () => {
    const mock = vi.fn().mockRejectedValue(new TypeError('offline'))
    vi.stubGlobal('fetch', mock)
    const lock = vi.fn()
    render(<BookingSubmit request={bookingRequest} onEdit={vi.fn()} onLockChange={lock} />)
    fireEvent.click(screen.getByRole('button', { name: '예약 생성' }))
    expect((await screen.findByRole('alert')).textContent).toContain(
      '예약 생성 여부를 확인할 수 없습니다',
    )
    fireEvent.click(screen.getByRole('button', { name: '예약 생성' }))
    expect(mock).toHaveBeenCalledTimes(1)
    expect(lock.mock.calls).toEqual([[true], [true]])
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('alert')))
    expect(screen.getByRole('link', { name: '내 예약에서 결과 확인' }).getAttribute('href')).toBe(
      '/reservations',
    )
  })
  it('does not navigate from a stale request after unmount', async () => {
    let resolve!: (value: Response) => void
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((next) => {
            resolve = next
          }),
      ),
    )
    const onComplete = vi.fn()
    const view = render(
      <BookingSubmit request={bookingRequest} onEdit={vi.fn()} onComplete={onComplete} />,
    )
    fireEvent.click(screen.getByRole('button', { name: '예약 생성' }))
    await waitFor(() => expect(resolve).toBeDefined())
    view.unmount()
    await act(async () => {
      resolve(Response.json(reservationResult))
    })
    expect(onComplete).not.toHaveBeenCalled()
  })
  it('keeps an unconfirmed result read-only and recovers with the original key without another POST', async () => {
    const mock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('response lost'))
      .mockResolvedValueOnce(Response.json({ status: 404 }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ ...reservationResult, status: 'CANCELLED' }))
    vi.stubGlobal('fetch', mock)
    const onComplete = vi.fn()
    render(<BookingSubmit request={bookingRequest} onEdit={vi.fn()} onComplete={onComplete} />)
    fireEvent.click(screen.getByRole('button', { name: '예약 생성' }))
    fireEvent.click(await screen.findByRole('button', { name: '요청 키로 예약 결과 확인' }))
    await screen.findByText(/처리 중이거나 조회 기간이 지났을 수 있습니다/)
    expect((screen.getByRole('button', { name: '예약 생성' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    fireEvent.click(screen.getByRole('button', { name: '요청 키로 예약 결과 확인' }))
    await screen.findByText('저장된 예약 결과를 확인했습니다.')
    expect(onComplete).toHaveBeenCalledExactlyOnceWith(42)
    const key = new Headers(mock.mock.calls[0][1]?.headers).get('Idempotency-Key')
    expect(key).not.toBeNull()
    expect(mock.mock.calls.map(([url, options]) => [url, options?.method])).toEqual([
      ['/api/v1/reservations', 'POST'],
      ['/api/v1/reservations/creation-result', 'GET'],
      ['/api/v1/reservations/creation-result', 'GET'],
    ])
    for (const [, options] of mock.mock.calls.slice(1)) {
      expect(new Headers(options?.headers).get('Idempotency-Key')).toBe(key)
      expect(options?.body).toBeUndefined()
    }
  })
  it.each(['network', 'timeout', 'cancelled', 'unexpected_response'] as const)(
    'never marks ambiguous %s failures retryable',
    (kind) => {
      expect(bookingFailure(new ApiError('failed', { kind })).recovery).toBe('verify')
    },
  )
  it.each([401, 403, 500])('handles auth/server %i without replay', (status) => {
    expect(bookingFailure(new ApiError('failed', { kind: 'http', status })).recovery).toBe('verify')
  })
})
