import type { AppIconName } from './components/icons'

export interface NavigationItem {
  path: string
  label: string
  icon: AppIconName
  permission: string
}

export interface NavigationSection {
  label: string
  items: NavigationItem[]
}

export const NAVIGATION: NavigationSection[] = [
  {
    label: '工作台',
    items: [
      { path: '/', label: '运行总览', icon: 'overview', permission: 'dashboard.read' },
      { path: '/production-counters', label: '生产计数', icon: 'counters', permission: 'counters.read' },
    ],
  },
  {
    label: '分发',
    items: [
      { path: '/pids', label: 'PID 清单', icon: 'pids', permission: 'pids.read' },
      { path: '/inventory', label: '授权码管理', icon: 'inventory', permission: 'codes.read' },
      { path: '/import', label: '批量导入', icon: 'import', permission: 'import.write' },
      { path: '/adb-writer', label: 'ADB 授权写入', icon: 'adb', permission: 'adb.write' },
      { path: '/telnet-writer', label: 'Telnet 授权写入', icon: 'telnet', permission: 'telnet.write' },
    ],
  },
  {
    label: '记录',
    items: [
      { path: '/allocations', label: '分配记录', icon: 'allocations', permission: 'allocations.read' },
      { path: '/logs', label: '操作记录', icon: 'logs', permission: 'logs.read' },
    ],
  },
]
