import { useEffect, useRef, useState } from 'react'
import type { BookingRequest } from '../../api/booking'
import { createReservation, getReservationCreationResult } from '../../api/reservation'
import { ApiError } from '../../api/errors'
import { bookingFailure } from './bookingFailure'
import { LoadingState } from '../ui/LoadingState'
import { getSessionVersion } from '../../state/accessToken'
import { Link } from 'react-router'
import { routePaths } from '../../app/routePaths'

export function BookingSubmit({
  request,
  onComplete,
  onEdit,
  onLockChange,
  onRecheck,
}: {
  request: BookingRequest
  onComplete?: (id: number) => void
  onEdit: () => void
  onLockChange?: (locked: boolean) => void
  onRecheck?: () => void
}) {
  const locked = useRef(false)
  const mounted = useRef(true)
  const creationKey = useRef<string | undefined>(undefined)
  const checking = useRef(false)
  const [state, setState] = useState<'ready' | 'pending' | 'success' | 'error'>('ready')
  const [failure, setFailure] = useState<ReturnType<typeof bookingFailure>>()
  const [completedId, setCompletedId] = useState<number>()
  const [canLookUp, setCanLookUp] = useState(false)
  const [recovered, setRecovered] = useState(false)
  const [isChecking, setIsChecking] = useState(false)
  const failureFocus = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (failure) {
      failureFocus.current?.focus()
      failureFocus.current?.scrollIntoView?.({ block: 'center' })
    }
  }, [failure])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  async function submit() {
    if (locked.current) return
    locked.current = true
    onLockChange?.(true)
    setState('pending')
    setFailure(undefined)
    const session = getSessionVersion()
    try {
      creationKey.current ??= crypto.randomUUID()
      setCanLookUp(true)
      const result = await createReservation(request, creationKey.current)
      if (!mounted.current || session !== getSessionVersion()) return
      setCompletedId(result.reservationId)
      setState('success')
      onComplete?.(result.reservationId)
    } catch (error) {
      if (!mounted.current || session !== getSessionVersion()) return
      const next = bookingFailure(error)
      locked.current = next.recovery !== 'edit'
      onLockChange?.(locked.current)
      setFailure(next)
      setState('error')
    }
  }

  async function checkResult() {
    if (checking.current || !creationKey.current) return
    checking.current = true
    setIsChecking(true)
    const session = getSessionVersion()
    try {
      const result = await getReservationCreationResult(creationKey.current)
      if (!mounted.current || session !== getSessionVersion()) return
      setCompletedId(result.reservationId)
      setFailure(undefined)
      setRecovered(true)
      setState('success')
      onComplete?.(result.reservationId)
    } catch (error) {
      if (!mounted.current || session !== getSessionVersion()) return
      setFailure({
        recovery: 'verify',
        message:
          error instanceof ApiError && error.status === 404
            ? '요청 키로 확인되는 예약이 아직 없습니다. 처리 중이거나 조회 기간이 지났을 수 있습니다. 새로 제출하기 전에 내 예약을 확인하세요.'
            : '예약 결과 조회에 실패했습니다. 예약 요청은 다시 전송하지 않았습니다. 내 예약에서 확인하거나 조회를 다시 시도하세요.',
      })
    } finally {
      checking.current = false
      if (mounted.current) setIsChecking(false)
    }
  }
  return (
    <>
      {state === 'pending' && (
        <LoadingState message="예약을 생성하고 있습니다. 중복 제출하지 마세요." />
      )}
      {failure && (
        <>
          <p ref={failureFocus} role="alert" tabIndex={-1}>
            {failure.message}
          </p>
          {failure.recovery === 'verify' && (
            <>
              {canLookUp && (
                <button type="button" disabled={isChecking} onClick={() => void checkResult()}>
                  {isChecking ? '예약 결과 확인 중' : '요청 키로 예약 결과 확인'}
                </button>
              )}
              <Link to={routePaths.reservations}>내 예약에서 결과 확인</Link>
            </>
          )}
          {failure.recovery === 'recheck' && onRecheck && (
            <button type="button" onClick={onRecheck}>
              가용 객실 다시 조회
            </button>
          )}
        </>
      )}
      {state === 'success' ? (
        <p role="status">
          {recovered ? '저장된 예약 결과를 확인했습니다.' : '예약이 생성되었습니다.'}{' '}
          <Link to={`${routePaths.reservations}/${completedId}`}>저장된 예약 확인</Link>
        </p>
      ) : (
        <div className="action-group booking-submit-actions">
          <button
            type="button"
            disabled={state === 'pending' || (state === 'error' && failure?.recovery !== 'edit')}
            onClick={() => {
              if (!locked.current) onEdit()
            }}
          >
            투숙객 정보 수정
          </button>
          <button
            type="button"
            disabled={state === 'pending' || (state === 'error' && failure?.recovery !== 'edit')}
            onClick={() => void submit()}
            className="primary-action"
            aria-busy={state === 'pending'}
          >
            {state === 'error' && failure?.recovery === 'edit'
              ? '예약 생성 다시 시도'
              : '예약 생성'}
          </button>
        </div>
      )}
    </>
  )
}
