import { useId, useState } from 'react'
import { mediaContentUrl, photoLicenses, type MediaResponse } from '../../api/media'

export function CatalogImage({
  image,
  priority = false,
  className = '',
  label = '사진',
  creditLinks = false,
}: {
  image: MediaResponse | null
  priority?: boolean
  className?: string
  label?: string
  creditLinks?: boolean
}) {
  return image ? (
    <Image
      key={image.url}
      image={image}
      priority={priority}
      className={className}
      creditLinks={creditLinks}
    />
  ) : (
    <div className={`catalog-image catalog-image-empty ${className}`}>
      <span>{label} 미제공</span>
    </div>
  )
}
function Image({
  image,
  priority,
  className,
  creditLinks,
}: {
  image: MediaResponse
  priority: boolean
  className: string
  creditLinks: boolean
}) {
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading')
  const creditId = useId()
  const credit = state === 'loaded' ? image.attribution : null
  const picture = (
    <div
      className={`catalog-image ${className}`}
      data-state={state}
      aria-busy={state === 'loading'}
    >
      {state === 'failed' ? (
        <span role="status">사진을 불러오지 못했습니다.</span>
      ) : (
        <img
          src={mediaContentUrl(image)}
          alt={image.altText}
          aria-describedby={credit ? creditId : undefined}
          width={image.width}
          height={image.height}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
          decoding="async"
          onLoad={() => setState('loaded')}
          onError={() => setState('failed')}
        />
      )}
      {credit && !creditLinks && (
        <div id={creditId} className="catalog-image-credit">
          사진: {credit.author} · {photoLicenses[credit.license].name}
        </div>
      )}
    </div>
  )
  if (!creditLinks) return picture
  return (
    <div>
      {picture}
      {credit && (
        <p id={creditId} className="catalog-photo-credit">
          사진: {credit.title} · {credit.author} · {photoLicenses[credit.license].name} · 재인코딩
          및 표시 크롭 가능
          {' · '}
          <a href={credit.sourceUrl} target="_blank" rel="noreferrer">
            원본 출처
          </a>
          {' · '}
          <a href={photoLicenses[credit.license].url} target="_blank" rel="noreferrer">
            라이선스
          </a>
        </p>
      )}
    </div>
  )
}
