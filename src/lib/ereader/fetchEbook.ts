export type FetchEbook = (url: string) => Promise<Blob>

export const fetchEbook: FetchEbook = async (url) => {
  const response = await fetch(url, {
    credentials: 'include',
    headers: { Accept: 'application/json' }
  })
  if (!response.ok) {
    throw new Error(`Failed to load ebook (${response.status})`)
  }
  return response.blob()
}
