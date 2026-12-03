import { apiClient } from './client'
import { ApiError } from './errors'
import type { BookingRequest, RepresentativeGuestRequest } from './booking'
import { validateAvailability } from './availabilityValidation'
import { toMinorUnits } from '../utils/money'
import { reservationPath, requireReservationIdentity } from './reservationContract'

// Projection of ReservationResponse fields used by reservation reads (not a new API DTO).
export interface ReservationResult {
  reservationId: number
  reservationNumber: string | null
  roomId: number
  guestCount: number
  representativeGuest: RepresentativeGuestRequest | null
  checkInDate: string
  checkOutDate: string
  stayNights: number
  totalAmount: number
  status: 'CONFIRMED' | 'CANCELLED'
}

export function readReservationResult(value: ReservationResult | undefined): ReservationResult {
  if (
    !value ||
    !Number.isSafeInteger(value.reservationId) ||
    value.reservationId < 1 ||
    !Number.isSafeInteger(value.roomId) ||
    value.roomId < 1 ||
    !(
      value.reservationNumber === null ||
      (typeof value.reservationNumber === 'string' &&
        /^RSV-\d{8}-[A-F0-9]{16}$/.test(value.reservationNumber))
    ) ||
    typeof value.checkInDate !== 'string' ||
    typeof value.checkOutDate !== 'string' ||
    validateAvailability(value) ||
    !Number.isSafeInteger(value.stayNights) ||
    value.stayNights < 1 ||
    (value.status !== 'CONFIRMED' && value.status !== 'CANCELLED') ||
    !(
      value.representativeGuest === null ||
      (value.representativeGuest &&
        ['name', 'email', 'phone'].every(
          (key) =>
            typeof value.representativeGuest?.[key as keyof RepresentativeGuestRequest] ===
            'string',
        ))
    )
  )
    throw new ApiError('예약 응답을 확인할 수 없습니다.', { kind: 'unexpected_response' })
  try {
    toMinorUnits(value.totalAmount, 19)
  } catch {
    throw new ApiError('예약 금액 응답이 올바르지 않습니다.', { kind: 'unexpected_response' })
  }
  return value
}

export async function createReservation(
  request: BookingRequest,
  creationKey?: string,
): Promise<ReservationResult> {
  // Recovery is an explicit GET; never replay the POST, even with a key.
  const result = readReservationResult(
    await apiClient.request<ReservationResult>('/reservations', {
      method: 'POST',
      body: request,
      ...(creationKey ? { headers: { 'Idempotency-Key': creationKey } } : {}),
      retryOnUnauthorized: false,
    }),
  )
  if (
    result.status !== 'CONFIRMED' ||
    !result.reservationNumber ||
    !result.representativeGuest ||
    result.roomId !== request.roomId ||
    result.guestCount !== request.guestCount ||
    result.checkInDate !== request.checkInDate ||
    result.checkOutDate !== request.checkOutDate
  )
    throw new ApiError('생성 결과를 확인할 수 없습니다.', { kind: 'unexpected_response' })
  return result
}

export async function getReservationCreationResult(
  creationKey: string,
): Promise<ReservationResult> {
  return readReservationResult(
    await apiClient.request<ReservationResult>('/reservations/creation-result', {
      headers: { 'Idempotency-Key': creationKey },
      retryOnUnauthorized: false,
    }),
  )
}

export async function getReservation(id: number, signal?: AbortSignal): Promise<ReservationResult> {
  const result = readReservationResult(
    await apiClient.request<ReservationResult>(reservationPath(id), { signal }),
  )
  return requireReservationIdentity(result, id)
}
