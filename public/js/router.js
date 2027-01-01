export function route() {
  const [page, query] = location.hash.slice(2).split('?')
  return { page: page || 'accounts', params: new URLSearchParams(query) }
}
