import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = await realpath(dirname(fileURLToPath(import.meta.url)))
const dist = join(source, 'dist')
const projectUrl = 'https://github.com/K4RF/reservation-platform'
const localGuide = `${projectUrl}/blob/develop/docs/testing/frontend-backend-integration.md`

const stays = [
  {
    id: 'tide-house',
    name: 'Tide House',
    city: '제주',
    region: '서귀포',
    setting: '해안의 집',
    capacity: 2,
    photo: 'tide-court',
    alt: '제주 바다를 바라보는 현무암 정원과 낮은 석조 건물',
    line: '바람이 머무는 바닷가의 집.',
    description: '낮은 현무암 담 너머로 수평선이 보입니다. 해가 기울면 밝은 돌과 나무의 질감이 드러나는, 제주의 조용한 오후를 담은 가상 공간입니다.',
    room: '오션 테라스',
  },
  {
    id: 'pine-house',
    name: 'Pine House',
    city: '강릉',
    region: '솔숲',
    setting: '숲속의 집',
    capacity: 4,
    photo: 'pine-house',
    alt: '곧게 뻗은 소나무 사이의 짙은 목조 숙소',
    line: '소나무 사이로 내려앉는 느린 오후.',
    description: '솔숲 사이로 빛이 드는 목조 집입니다. 창 너머 가까운 나무의 결이 보이고, 낮은 처마 아래에서 하루의 빛이 바뀌는 모습을 바라볼 수 있습니다.',
    room: '포레스트 라운지',
  },
  {
    id: 'courtyard-stay',
    name: 'Courtyard Stay',
    city: '서울',
    region: '종로',
    setting: '도심의 집',
    capacity: 2,
    photo: 'courtyard',
    alt: '단풍나무가 놓인 한옥풍의 조용한 마당',
    line: '도시의 리듬에서 잠시 벗어나는 마당.',
    description: '오래된 골목을 떠올리게 하는 단정한 지붕과 밝은 마당을 담았습니다. 나무 그늘이 깊어지는 시간이 이 작은 도심 공간의 중심입니다.',
    room: '코트야드 룸',
  },
]

function header(home) {
  return `<header class="mast${home ? ' mast--overlay' : ''}">
    <div class="mast-inner">
      <a class="brand" href="/" aria-label="Reservation Platform 홈"><span class="monogram" aria-hidden="true">R</span><span>Reservation<br>Platform</span></a>
      <nav aria-label="주 메뉴"><a href="/explore">숙소 둘러보기</a><a href="/#project">프로젝트</a></nav>
      <a class="source-link" href="${projectUrl}">GitHub <span aria-hidden="true">↗</span></a>
    </div>
  </header>`
}

function layout(title, main, { home = false, search = false } = {}) {
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="가상 숙소 탐색과 예약 정합성 설계를 담은 Reservation Platform 포트폴리오">
  <meta name="theme-color" content="#253b59">
  <title>${title}</title>
  <link rel="stylesheet" href="/assets/style.css">
  ${search ? '<script type="module" src="/assets/explore.js"></script>' : ''}
</head>
<body>
  <a class="skip-link" href="#main">본문 바로가기</a>
  ${header(home)}
  <main id="main" tabindex="-1">${main}</main>
  <footer class="footer"><div class="container footer-row"><span>Reservation Platform</span><span>가상 숙소 · AI 생성 이미지 · 실예약을 받지 않는 포트폴리오</span><a href="${projectUrl}">GitHub <span aria-hidden="true">↗</span></a></div></footer>
</body>
</html>
`
}

function searchForm() {
  return `<form class="search-bar" action="/explore" method="get" role="search" aria-label="가상 숙소 검색">
    <label>여행지 <select name="city"><option value="">모든 여행지</option>${stays.map(({ city }) => `<option value="${city}">${city}</option>`).join('')}</select></label>
    <label>숙박 인원 <select name="guests"><option value="">인원 전체</option>${[1, 2, 3, 4].map((count) => `<option value="${count}">${count}명</option>`).join('')}</select></label>
    <button class="button" type="submit">숙소 찾기 <span aria-hidden="true">↗</span></button>
  </form>`
}

function card(stay, home = false) {
  return `<article class="${home ? 'feature-card' : 'stay-card'}" data-city="${stay.city}" data-capacity="${stay.capacity}">
    <a class="${home ? 'feature-link' : 'stay-link'}" href="/stays/${stay.id}">
      <img src="/assets/${stay.photo}.webp" width="1200" height="800" loading="lazy" alt="${stay.alt}">
      <div class="card-copy"><p class="location">${stay.city} · ${stay.region}</p><h3 lang="en">${stay.name}</h3><p>${home ? stay.line : `${stay.setting} · 최대 ${stay.capacity}명`}</p></div>
      <span class="card-arrow" aria-hidden="true">↗</span>
    </a>
  </article>`
}

const home = `<section class="hero" aria-labelledby="hero-title">
    <img class="hero-image" width="1600" height="900" src="/assets/home-a1-1600.webp" srcset="/assets/home-a1-800.webp 800w, /assets/home-a1-1600.webp 1600w" sizes="100vw" fetchpriority="high" alt="바다와 석조 건물을 그린 AI 콘셉트 이미지">
    <div class="container hero-inner">
      <div class="hero-copy">
        <h1 id="hero-title" lang="en">Somewhere you<br class="desktop-break"> can <em>slow down.</em></h1>
        <p>일상에서 한 걸음, 당신만의 머무름.<br>마음이 먼저 도착하는 곳을 찾아보세요.</p>
      </div>
      ${searchForm()}
      <p class="hero-caption">가상 숙소를 둘러보는 포트폴리오 · AI 생성 이미지</p>
    </div>
  </section>
  <section class="container collection" aria-labelledby="collection-title">
    <div class="section-heading"><div><h2 id="collection-title" lang="en">Stay for the <em>feeling.</em></h2><p>바닷가와 솔숲, 서로 다른 두 가지 머무름.</p></div><a class="text-link" href="/explore">모든 숙소 보기 <span aria-hidden="true">↗</span></a></div>
    <div class="feature-grid">${stays.slice(0, 2).map((stay) => card(stay, true)).join('')}</div>
  </section>
  <section class="project" id="project" aria-labelledby="project-title">
    <div class="container project-inner">
      <div class="project-lead"><h2 id="project-title">예약이 겹치지 않도록.</h2><p>Reservation Platform은 여러 요청이 같은 객실에 도착해도 예약과 재고의 정합성을 지키는 과정을 구현한 프로젝트입니다.</p><a class="text-link" href="${localGuide}">전체 시스템 로컬 시연 가이드 <span aria-hidden="true">↗</span></a></div>
      <dl class="project-list">
        <div><dt>MySQL</dt><dd>예약과 날짜별 재고를 한 트랜잭션에서 변경합니다.</dd></div>
        <div><dt>Redis</dt><dd>객실 단위 락으로 같은 객실에 대한 예약 생성을 직렬화합니다.</dd></div>
        <div><dt>Kafka</dt><dd>Outbox로 이벤트를 발행하고 Consumer가 Event ID 중복을 확인합니다.</dd></div>
      </dl>
    </div>
  </section>`

const explore = `<section class="container explore" aria-labelledby="explore-title">
    <div class="page-heading"><h1 id="explore-title">머물 곳을 찾아보세요.</h1><p>가상 숙소를 여행지와 객실 정원으로 탐색할 수 있습니다.</p></div>
    ${searchForm()}
    <noscript><p>필터를 사용하려면 JavaScript를 켜 주세요. 아래 숙소는 바로 열 수 있습니다.</p></noscript>
    <div class="results-heading"><h2>숙소 목록</h2><p id="result-count" aria-live="polite">${stays.length}곳</p></div>
    <div class="stay-grid">${stays.map((stay) => card(stay)).join('')}</div>
    <div class="empty" id="empty" hidden><h3>조건에 맞는 숙소가 없습니다.</h3><p>여행지 또는 숙박 인원을 바꿔 보세요.</p><a class="text-link" href="/explore">필터 초기화 <span aria-hidden="true">↗</span></a></div>
  </section>`

function detail(stay) {
  const hasRoomPhoto = stay.id === 'tide-house'
  return `<article class="container detail">
    <a class="text-link back-link" href="/explore" id="back-to-explore"><span aria-hidden="true">←</span> 숙소 둘러보기</a>
    <header class="page-heading detail-heading"><p class="location">${stay.city} · ${stay.region} · 가상 숙소</p><h1 lang="en">${stay.name}</h1><p>${stay.line}</p></header>
    <div class="gallery${hasRoomPhoto ? ' gallery--pair' : ''}">
      <img width="1200" height="800" src="/assets/${stay.photo}.webp" alt="${stay.alt}">
      ${hasRoomPhoto ? '<img width="1200" height="800" src="/assets/tide-room.webp" alt="오크 벽과 흰 리넨, 바다를 향한 창이 있는 가상 객실">' : ''}
    </div>
    <div class="detail-grid"><div class="detail-story"><section><h2>숙소 소개</h2><p>${stay.description}</p></section><section id="rooms"><h2>객실</h2><div class="room"><h3>${stay.room}</h3><p>최대 ${stay.capacity}명</p></div></section></div>
    <aside class="detail-aside" aria-label="시연 범위"><h2>객실을 둘러보세요.</h2><p>숙소와 객실은 가상입니다. 실제 예약 흐름은 로컬 시연 가이드에서 확인할 수 있습니다.</p><a class="button" href="#rooms">객실 정보 <span aria-hidden="true">↓</span></a><a class="text-link" href="${localGuide}">로컬 시연 가이드 <span aria-hidden="true">↗</span></a></aside></div>
  </article>`
}

const notFound = `<section class="container missing"><h1>페이지를 찾을 수 없습니다.</h1><p>숙소 목록에서 머무를 곳을 다시 찾아보세요.</p><a class="button" href="/explore">숙소 둘러보기 <span aria-hidden="true">↗</span></a></section>`

const pages = new Map([
  ['index.html', layout('Reservation Platform', home, { home: true })],
  ['404.html', layout('페이지를 찾을 수 없습니다 | Reservation Platform', notFound)],
  ['pages/explore.html', layout('숙소 둘러보기 | Reservation Platform', explore, { search: true })],
  ...stays.map((stay) => [`pages/${stay.id}.html`, layout(`${stay.name} | Reservation Platform`, detail(stay), { search: true })]),
])

const assets = new Map([
  ['style.css', join(source, 'style.css')],
  ['explore.js', join(source, 'explore.js')],
  ...['tide-court', 'tide-room', 'pine-house', 'courtyard'].map((name) => [`${name}.webp`, join(source, 'assets', `${name}.webp`)]),
  ...[800, 1600].map((width) => [`home-a1-${width}.webp`, join(source, '..', 'frontend', 'src', 'assets', 'brand', `home-a1-${width}.webp`)]),
])

const assetContents = await Promise.all([...assets].map(async ([name, path]) => [name, await readFile(path)]))

// The build replaces only its own checked output directory. Never follow reparse points.
const previous = await lstat(dist).catch((error) => {
  if (error.code !== 'ENOENT') throw error
  return null
})
if (previous) {
  if (!previous.isDirectory() || previous.isSymbolicLink() || await realpath(dist) !== dist) {
    throw new Error(`Invalid portfolio build directory: ${dist}`)
  }
  await rm(dist, { recursive: true })
}
await mkdir(join(dist, 'assets'), { recursive: true })
await mkdir(join(dist, 'pages'))
await Promise.all([
  ...[...pages].map(([name, html]) => writeFile(join(dist, name), html)),
  ...assetContents.map(([name, contents]) => writeFile(join(dist, 'assets', name), contents)),
])
console.log(`Built ${pages.size} pages and ${assets.size} assets in portfolio/dist.`)
