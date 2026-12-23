import { api, json } from './client'
import type { AdbDeviceState, AdbWriteInput, AdbWriteResult, TelnetSettings, TelnetWriteInput } from './types'

export const adbApi = {
  devices: () => api<AdbDeviceState>('/api/admin/adb/devices'),
  write: (input: AdbWriteInput) => api<AdbWriteResult>('/api/admin/adb/write', json('POST', input)),
  reboot: (serial: string) => api<{ serial: string; rebooting: boolean }>('/api/admin/adb/reboot', json('POST', { serial })),
}

export const telnetApi = {
  check: (settings: TelnetSettings) =>
    api<{ connected: boolean; host: string; port: number }>('/api/admin/telnet/check', json('POST', settings)),
  write: (input: TelnetWriteInput) =>
    api<Record<string, string>>('/api/admin/telnet/write', json('POST', input)),
  reboot: (settings: TelnetSettings) =>
    api<{ host: string; port: number; rebooting: boolean }>('/api/admin/telnet/reboot', json('POST', settings)),
}
