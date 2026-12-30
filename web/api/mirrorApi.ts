import { api, json } from './client'
import type { MirrorImportData, MirrorPreviewData, MirrorStatusData } from './types'

export const mirrorApi = {
  status: () => api<MirrorStatusData>('/api/admin/mirror/status'),
  /**
   * Sends the full `.tar.gz` package as a raw gzip body. The contract's `application/gzip`
   * Content-Type replaces any form boundary, and the file is passed through untouched
   * (the shared client keeps a Blob body's Content-Type).
   */
  preview: (file: File | Blob) =>
    api<MirrorPreviewData>('/api/admin/mirror/preview', {
      method: 'POST',
      body: file,
      headers: { 'content-type': 'application/gzip' },
    }),
  /** Confirms a preview; the server replaces all local data atomically without restarting. */
  import: (previewId: string) =>
    api<MirrorImportData>('/api/admin/mirror/import', json('POST', { previewId })),
}
