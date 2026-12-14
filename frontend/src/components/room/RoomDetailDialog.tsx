import { useCallback, useEffect, useRef } from 'react'
import { getRoom, type RoomResponse } from '../../api/room'
import { formatCatalogPrice, hasKrwCatalogPrices } from '../../utils/money'
import type { RoomMetadata } from '../../api/roomMetadata'
import { ApiError } from '../../api/errors'
import { useDetailQuery } from '../../pages/useDetailQuery'
import { ErrorState } from '../ui/ErrorState'
import { LoadingState } from '../ui/LoadingState'
import type { RoomDetailContext } from './RoomDetailTrigger'
import { CatalogGallery } from '../media/CatalogGallery'

function sameRoom(left: RoomResponse, right: RoomResponse) {
  return (
    left.name === right.name &&
    left.capacity === right.capacity &&
    left.nightlyPrice === right.nightlyPrice &&
    left.status === right.status &&
    left.amenities.length === right.amenities.length &&
    left.amenities.every((item) => right.amenities.includes(item))
  )
}

function RoomDetailMetadata({ id, metadata }: { id: string; metadata: RoomMetadata }) {
  const { description, bedConfiguration, areaSquareMeters, view } = metadata
  const details = [
    { label: '침대 구성', value: bedConfiguration?.trim() ? bedConfiguration : null },
    {
      label: '면적',
      value:
        areaSquareMeters === null
          ? null
          : `${areaSquareMeters.toLocaleString('ko-KR', { maximumFractionDigits: 2 })} ㎡`,
    },
    { label: '전망', value: view?.trim() ? view : null },
  ].filter(({ value }) => value !== null)
  const hasDescription = !!description?.trim()
  if (!hasDescription && details.length === 0) return null

  return (
    <section className="room-detail-section room-detail-metadata" aria-labelledby={id}>
      <h3 id={id}>객실 소개</h3>
      {hasDescription && <p className="room-detail-description">{description}</p>}
      {details.length > 0 && (
        <dl className="room-detail-features">
          {details.map(({ label, value }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}

export function RoomDetailDialog({
  room: snapshot,
  context,
  id,
  onClose,
}: {
  room: RoomResponse
  context: RoomDetailContext
  id: string
  onClose: (room?: RoomResponse) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const load = useCallback(
    async (signal: AbortSignal) => {
      const room = await getRoom(snapshot.roomId, signal)
      if (room.accommodationId !== snapshot.accommodationId) {
        throw new ApiError('객실의 숙소 정보가 일치하지 않습니다.', { kind: 'unexpected_response' })
      }
      return room
    },
    [snapshot.roomId, snapshot.accommodationId],
  )
  const { state, retry } = useDetailQuery(load)

  useEffect(() => {
    const element = dialog.current!
    const bodyOverflow = document.body.style.overflow
    const rootOverflow = document.documentElement.style.overflow
    document.body.style.overflow = 'hidden'
    document.documentElement.style.overflow = 'hidden'
    element.showModal()
    closeButton.current?.focus({ preventScroll: true })
    return () => {
      if (element.open) element.close()
      document.body.style.overflow = bodyOverflow
      document.documentElement.style.overflow = rootOverflow
    }
  }, [])

  const room = state.status === 'success' ? state.data : null
  const canSelect =
    room &&
    context.onSelect &&
    context.request &&
    room.status === 'ACTIVE' &&
    room.capacity >= context.request.guestCount &&
    sameRoom(room, snapshot)

  return (
    <dialog
      className="room-detail-dialog"
      ref={dialog}
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return
        const controls = [
          ...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]'),
        ].filter((control) => control.tabIndex >= 0 && !control.closest('[hidden]'))
        const first = controls[0]
        const last = controls[controls.length - 1]
        const target = event.shiftKey ? last : first
        if (
          (event.shiftKey && document.activeElement === first) ||
          (!event.shiftKey && document.activeElement === last)
        ) {
          event.preventDefault()
          target?.focus()
        }
      }}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <header className="room-detail-header">
        <div>
          <p className="room-detail-eyebrow">객실 상세</p>
          <h2 id={`${id}-title`}>{room?.name ?? snapshot.name}</h2>
        </div>
        <button
          type="button"
          className="room-detail-close"
          ref={closeButton}
          aria-label="객실 상세 닫기"
          onClick={() => onClose()}
        >
          <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none">
            <path
              d="M6 6l12 12M18 6L6 18"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </header>
      <div className="room-detail-body">
        {state.status === 'loading' && <LoadingState message="객실 상세를 불러오고 있습니다." />}
        {state.status === 'error' && (
          <ErrorState
            message={
              state.notFound
                ? '객실을 찾을 수 없습니다. 목록을 다시 확인하세요.'
                : '객실 상세를 확인하지 못했습니다. 다시 시도하세요.'
            }
            onRetry={retry}
          />
        )}
        {room && (
          <>
            <div className="room-detail-media">
              <CatalogGallery images={room.images} label="객실 사진" inline demoFallback="room" />
            </div>
            <div className="room-detail-summary">
              <dl className="room-detail-facts">
                <div>
                  <dt>수용 인원</dt>
                  <dd>최대 {room.capacity}명</dd>
                </div>
                <div>
                  <dt>기본 1박 가격</dt>
                  <dd className="room-detail-price">{formatCatalogPrice(room.nightlyPrice)}</dd>
                </div>
              </dl>
              {room.status === 'INACTIVE' && <p className="catalog-status">운영 중지</p>}
              <p className="room-detail-note">
                날짜에 따라 요금이 달라질 수 있어요.
                {!hasKrwCatalogPrices() && ' 통화는 제공되지 않았어요.'}
              </p>
            </div>
            {room.metadata && <RoomDetailMetadata id={`${id}-metadata`} metadata={room.metadata} />}
            {room.amenities.length > 0 && (
              <section className="room-detail-section" aria-labelledby={`${id}-amenities`}>
                <h3 id={`${id}-amenities`}>편의시설</h3>
                <ul className="catalog-amenities" aria-label="상세 객실 편의시설">
                  {room.amenities.map((item) => (
                    <li key={item}>{item === 'WIFI' ? '와이파이' : '에어컨'}</li>
                  ))}
                </ul>
              </section>
            )}
            {context.onSelect && context.request ? (
              <footer className="room-detail-footer">
                <div>
                  <p className="room-detail-stay">
                    {context.request.checkInDate} ~ {context.request.checkOutDate} ·{' '}
                    {context.request.guestCount}명
                  </p>
                  {canSelect ? (
                    <p className="room-detail-note">객실을 선택해도 예약이 확정되지는 않아요.</p>
                  ) : (
                    <p className="room-detail-note" role="status">
                      객실 또는 수용 조건이 바뀌었어요. 닫고 가용성을 다시 조회하세요.
                    </p>
                  )}
                </div>
                <button
                  className="primary-action"
                  type="button"
                  disabled={!canSelect}
                  onClick={() => onClose(room)}
                >
                  이 객실 선택
                </button>
              </footer>
            ) : (
              room.status === 'ACTIVE' && (
                <p className="room-detail-note">
                  객실을 선택하려면 날짜와 인원으로 가용 객실을 먼저 조회해 주세요.
                </p>
              )
            )}
          </>
        )}
      </div>
    </dialog>
  )
}
