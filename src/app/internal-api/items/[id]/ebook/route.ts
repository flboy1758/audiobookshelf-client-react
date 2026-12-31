import { buildBackendUrl, invalidPathParamResponse, proxyBackendStreamingResponse } from '@/lib/serverBackendProxy'
import { cookies } from 'next/headers'
import { NextRequest } from 'next/server'

/**
 * Proxy endpoint for primary ebook file requests.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const cookieStore = await cookies()
  // The audio in read-along EPUBs is left out because the audio player plays the tracks of the book
  const backendUrl = buildBackendUrl`/api/items/${id}/ebook?noOverlayAudio=1`
  if (!backendUrl) return invalidPathParamResponse()

  return proxyBackendStreamingResponse(request, cookieStore, backendUrl, {
    logLabel: 'EbookProxy',
    errorMessage: 'Failed to fetch ebook',
    cacheControl: 'private, no-cache'
  })
}
