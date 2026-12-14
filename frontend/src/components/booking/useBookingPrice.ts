import { useCallback } from 'react'
import type { AvailabilityRequest } from '../../api/availabilityValidation'
import { getBookingPrice } from '../../api/bookingPrice'
import { useDetailQuery } from '../../pages/useDetailQuery'

export function useBookingPrice(
  roomId: number | undefined,
  { checkInDate, checkOutDate }: AvailabilityRequest,
) {
  const load = useCallback(
    (signal: AbortSignal) =>
      roomId === undefined
        ? Promise.reject(new Error('No room selected'))
        : getBookingPrice(roomId, checkInDate, checkOutDate, signal),
    [roomId, checkInDate, checkOutDate],
  )
  return useDetailQuery(load, roomId !== undefined)
}

export type BookingPriceQuery = ReturnType<typeof useBookingPrice>
