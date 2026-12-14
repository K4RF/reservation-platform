import type { RoomResponse } from '../../api/room'
import { RoomDetailTrigger, type RoomDetailContext } from './RoomDetailTrigger'
import { CatalogImage } from '../media/CatalogImage'
import { ActionIcon } from '../ui/ActionIcon'
import { formatCatalogPrice } from '../../utils/money'

export function RoomCard({
  room,
  detail,
  selection,
}: {
  room: RoomResponse
  detail?: RoomDetailContext
  selection?: { selected: boolean; onSelect: () => void }
}) {
  const price = formatCatalogPrice(room.nightlyPrice)
  const status = selection
    ? selection.selected
      ? '선택된 객실'
      : '예약 가능'
    : room.status === 'ACTIVE'
      ? '운영 중'
      : '운영 중지'
  return (
    <article
      className={`accommodation-card catalog-room-card${detail ? ' catalog-room-card-exploration' : ''}${selection?.selected ? ' catalog-room-card-selected' : ''}`}
    >
      {detail && (
        <CatalogImage image={room.representativeImage} label="객실 사진" demoFallback="room" />
      )}
      <div className="room-card-content">
        <h3>{room.name}</h3>
        <p>최대 {room.capacity}명</p>
        <p className="catalog-status">{status}</p>
        {room.amenities.length > 0 && (
          <ul className="catalog-amenities" aria-label="객실 편의시설">
            {room.amenities.map((item) => (
              <li key={item}>{item === 'WIFI' ? '와이파이' : '에어컨'}</li>
            ))}
          </ul>
        )}
        {detail || selection ? (
          <div className="room-card-footer">
            <p className="room-card-rate">
              <span>기본 1박 가격</span>
              <strong>{price}</strong>
            </p>
            <div className="room-card-actions">
              {detail && <RoomDetailTrigger room={room} context={detail} />}
              {selection && (
                <button
                  className="primary-action room-card-select"
                  type="button"
                  aria-label={`${room.name} 선택`}
                  aria-pressed={selection.selected}
                  onClick={selection.onSelect}
                >
                  {selection.selected ? '선택됨' : '선택'}
                  <ActionIcon name={selection.selected ? 'check' : 'chevron'} />
                </button>
              )}
            </div>
            {selection?.selected && (
              <a className="selection-review-jump" href="#room-selection-panel-title">
                선택한 객실 확인하기 ↓
              </a>
            )}
          </div>
        ) : (
          <p className="room-base-price">기본 1박 가격: {price}</p>
        )}
      </div>
    </article>
  )
}
