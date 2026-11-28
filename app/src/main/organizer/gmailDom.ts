/** These functions inspect rendered Gmail DOM only. Never execute mail text or follow mail links. */
export function gmailView() {
  const main = document.querySelector('[role="main"]')
  const search = document.querySelector('input[name="q"], input[aria-label="Search mail"], input[aria-label="메일 검색"]')
  const identity = [...document.querySelectorAll('[aria-label], [data-email]')].filter(el => el.closest('header, [role="banner"], #gb')).map(el => `${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-email') || ''}`).join(' ')
  const account = identity.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]
  const rows = [...(main?.querySelectorAll('tr.zA') || [])]
  const threads = rows.slice(0, 3).map(row => {
    const data = row.querySelector('[data-legacy-thread-id]') || (row.hasAttribute('data-legacy-thread-id') ? row : null)
    const id = data?.getAttribute('data-legacy-thread-id') || ''
    const title = row.querySelector('.bog')?.textContent?.trim().slice(0, 500) || 'Gmail 검색 결과'
    return { id, title }
  })
  const mainText = main?.textContent || ''
  const empty = /No conversations found|No results found|일치하는 대화가 없습니다|검색결과가 없습니다|검색 결과가 없습니다|검색어와 일치하는/.test(mainText)
  return { origin: location.origin, path: location.pathname, hash: location.hash, signedIn: !!(main && search), account, threads, rowCount: rows.length, empty, ready: document.readyState === 'complete' }
}
export function gmailMessage() {
  const main = document.querySelector('[role="main"]')
  const subject = main?.querySelector('h2.hP, h2[data-legacy-thread-id]')?.textContent?.trim() || ''
  const messages = [...(main?.querySelectorAll('.adn') || [])].map(container => {
    const body = container.querySelector('.a3s')
    const sender = container.querySelector('[email]')
    const date = container.querySelector('.g3')
    return { sender: [sender?.getAttribute('name'), sender?.getAttribute('email')].filter(Boolean).join(' '), date: date?.getAttribute('title') || date?.textContent || '', text: (body as HTMLElement | null)?.innerText?.trim().slice(0, 20_000) || '' }
  }).filter(m => m.text).slice(-8)
  // Some Gmail layouts have message bodies outside .adn; only the message-body region is eligible.
  if (!messages.length && main) for (const body of [...main.querySelectorAll('.a3s')].slice(-8)) {
    const text = (body as HTMLElement).innerText?.trim().slice(0, 20_000); if (text) messages.push({ sender: '', date: '', text })
  }
  return { origin: location.origin, subject, messages }
}
export const GMAIL_VIEW_SCRIPT = `(${gmailView.toString()})()`
export const GMAIL_MESSAGE_SCRIPT = `(${gmailMessage.toString()})()`
