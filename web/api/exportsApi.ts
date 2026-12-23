import { downloadFile } from './client'

export const exportsApi = {
  template: () => downloadFile('/api/admin/imports/template'),
  assigned: () => downloadFile('/api/admin/exports/assigned'),
  pidRemarks: () => downloadFile('/api/admin/exports/pid-remarks'),
}
