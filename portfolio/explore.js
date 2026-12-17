const cards = [...document.querySelectorAll('.stay-card')]
const form = document.querySelector('.explore form')
const back = document.querySelector('#back-to-explore')
const params = new URLSearchParams(window.location.search)
const cities = ['제주', '강릉', '서울']
const guestOptions = ['1', '2', '3', '4']
const city = cities.includes(params.get('city')) ? params.get('city') : ''
const guests = guestOptions.includes(params.get('guests')) ? params.get('guests') : ''
const query = new URLSearchParams()

if (city) query.set('city', city)
if (guests) query.set('guests', guests)
const queryString = query.size ? `?${query}` : ''

if (form) {
  form.elements.city.value = city
  form.elements.guests.value = guests
  let count = 0
  for (const card of cards) {
    const matchesCity = !city || city === card.dataset.city
    const fitsGuests = !guests || Number(guests) <= Number(card.dataset.capacity)
    card.hidden = !(matchesCity && fitsGuests)
    if (!card.hidden) count++
    card.querySelector('a').href += queryString
  }
  document.querySelector('#result-count').textContent = `${count}곳`
  document.querySelector('#empty').hidden = count !== 0
}

if (back) back.href = `/explore${queryString}`
