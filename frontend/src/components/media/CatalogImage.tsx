import { useId, useState } from 'react'
import { mediaContentUrl, photoLicenses, type MediaResponse } from '../../api/media'
import { demoCatalogPhotos, type DemoCatalogPhotoKind } from '../../utils/demoCatalogPhotos'

export function CatalogImage({
  image,
  priority = false,
  className = '',
  label = '사진',
  creditLinks = false,
  demoFallback,
}: {
  image: MediaResponse | null
  priority?: boolean
  className?: string
  label?: string
  creditLinks?: boolean
  demoFallback?: DemoCatalogPhotoKind
}) {
  return image ? (
    <Image
      key={image.url}
      image={image}
      priority={priority}
      className={className}
      creditLinks={creditLinks}
    />
  ) : demoFallback && import.meta.env.DEV && import.meta.env.VITE_DEMO_CATALOG_PHOTOS === 'true' ? (
    <DemoPhoto
      key={demoFallback}
      kind={demoFallback}
      className={className}
      label={label}
      priority={priority}
    />
  ) : (
    <EmptyPhoto label={label} className={className} />
  )
}

function EmptyPhoto({ label, className }: { label: string; className: string }) {
  return (
    <div className={`catalog-image catalog-image-empty ${className}`}>
      <span>{label} 미제공</span>
    </div>
  )
}

function DemoPhoto({
  kind,
  className,
  label,
  priority,
}: {
  kind: DemoCatalogPhotoKind
  className: string
  label: string
  priority: boolean
}) {
  const [failed, setFailed] = useState(false)
  if (failed) return <EmptyPhoto label={label} className={className} />
  return (
    <div className={`catalog-image catalog-image-demo ${className}`}>
      <img
        src={demoCatalogPhotos[kind]}
        alt={`AI 생성 ${kind === 'room' ? '객실' : '숙소'} 예시 — 실제 사진 아님`}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        onError={() => setFailed(true)}
      />
      <span className="catalog-image-demo-label" aria-hidden="true">
        데모 이미지
      </span>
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
