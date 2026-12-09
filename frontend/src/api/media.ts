import { apiConfig } from '../config/api'

export const photoLicenses = {
  KOGL_1: { name: '공공누리 1유형', url: 'https://www.kogl.or.kr/info/licenseType1.do' },
  CC_BY_4_0: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
} as const

export interface MediaAttribution {
  title: string
  author: string
  license: keyof typeof photoLicenses
  sourceUrl: string
}

export interface MediaResponse {
  mediaId: number
  url: string
  altText: string
  width: number
  height: number
  byteSize: number
  contentType: 'image/jpeg' | 'image/png' | 'image/webp'
  sortOrder: number
  attribution?: MediaAttribution | null
}
export interface CatalogMedia {
  representativeImage: MediaResponse | null
  images: MediaResponse[]
}

function isAttribution(value: unknown): value is MediaAttribution {
  if (!value || typeof value !== 'object') return false
  const credit = value as MediaAttribution
  if (
    typeof credit.title !== 'string' ||
    !credit.title.trim() ||
    credit.title.length > 120 ||
    typeof credit.author !== 'string' ||
    !credit.author.trim() ||
    credit.author.length > 100 ||
    typeof credit.sourceUrl !== 'string' ||
    credit.sourceUrl.length > 500
  )
    return false
  try {
    const url = new URL(credit.sourceUrl)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash)
      return false
    if (credit.license === 'KOGL_1')
      return (
        url.hostname === 'korean.visitkorea.or.kr' &&
        url.pathname === '/detail/ms_detail.do' &&
        /^\?cotid=[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(url.search)
      )
    return (
      credit.license === 'CC_BY_4_0' &&
      url.hostname === 'commons.wikimedia.org' &&
      !url.search &&
      /^\/wiki\/File:[^/]+$/.test(url.pathname)
    )
  } catch {
    return false
  }
}

function sameAttribution(a: MediaResponse['attribution'], b: MediaResponse['attribution']) {
  if (!a || !b) return a == null && b == null
  return (
    a.author === b.author &&
    a.title === b.title &&
    a.license === b.license &&
    a.sourceUrl === b.sourceUrl
  )
}

// Only the Backend content endpoint is accepted, never arbitrary HTML/remote/data URLs.
export function isMedia(value: unknown): value is MediaResponse {
  if (!value || typeof value !== 'object') return false
  const row = value as MediaResponse
  return (
    Number.isSafeInteger(row.mediaId) &&
    row.mediaId > 0 &&
    row.url === `/api/v1/media/${row.mediaId}/content` &&
    typeof row.altText === 'string' &&
    row.altText.trim().length > 0 &&
    row.altText.length <= 300 &&
    [row.width, row.height].every((v) => Number.isInteger(v) && v > 0 && v <= 8192) &&
    Number.isInteger(row.byteSize) &&
    row.byteSize > 0 &&
    row.byteSize <= 10 * 1024 * 1024 &&
    ['image/jpeg', 'image/png', 'image/webp'].includes(row.contentType) &&
    Number.isSafeInteger(row.sortOrder) &&
    row.sortOrder >= 0 &&
    (row.attribution == null || isAttribution(row.attribution))
  )
}
export function isMediaList(value: unknown, limit = 20): value is MediaResponse[] {
  return (
    Array.isArray(value) &&
    value.length <= limit &&
    value.every(isMedia) &&
    new Set(value.map((image) => image.mediaId)).size === value.length &&
    value.every(
      (image, i) =>
        i === 0 ||
        image.sortOrder > value[i - 1].sortOrder ||
        (image.sortOrder === value[i - 1].sortOrder && image.mediaId > value[i - 1].mediaId),
    )
  )
}
export function hasCatalogMedia(value: object, limit = 20): boolean {
  const row = value as CatalogMedia
  return (
    isMediaList(row.images, limit) &&
    (row.images.length === 0
      ? row.representativeImage === null
      : isMedia(row.representativeImage) &&
        sameAttribution(row.images[0].attribution, row.representativeImage.attribution) &&
        Object.keys(row.images[0])
          .filter((key) => key !== 'attribution')
          .every(
            (key) =>
              row.images[0][key as keyof MediaResponse] ===
              row.representativeImage![key as keyof MediaResponse],
          ))
  )
}

// The response URL is API-origin-relative. Keep a reverse proxy's configured API prefix too.
export function mediaContentUrl(image: MediaResponse, baseUrl = apiConfig.baseUrl): string {
  if (!isMedia(image)) throw new RangeError('Invalid media content')
  return `${baseUrl.replace(/\/+$/, '')}/media/${image.mediaId}/content`
}
