import type { DeploymentMode } from './api/types'
import type { AppIconName } from './components/icons'
import { allowsDeploymentMode } from './utils/deployment'

export interface NavigationItem {
  path: string
  label: string
  icon: AppIconName
  permission: string
  /** Deployment modes that may see this entry; omitted means every mode. */
  modes?: readonly DeploymentMode[]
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
      { path: '/snapshots', label: '数据快照', icon: 'database', permission: 'mirror.read', modes: ['mirror'] },
    ],
  },
  {
    label: '分发',
    items: [
      { path: '/pids', label: 'PID 清单', icon: 'pids', permission: 'pids.read' },
      { path: '/inventory', label: '授权码管理', icon: 'inventory', permission: 'codes.read' },
      { path: '/import', label: '批量导入', icon: 'import', permission: 'import.write' },
      { path: '/adb-writer', label: 'ADB 授权写入', icon: 'adb', permission: 'adb.write', modes: ['normal'] },
      { path: '/telnet-writer', label: 'Telnet 授权写入', icon: 'telnet', permission: 'telnet.write', modes: ['normal'] },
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

/** Navigation filtered by deployment mode and the session's permission check. */
export function navigationFor(mode: DeploymentMode, can: (permission?: string) => boolean): NavigationSection[] {
  return NAVIGATION.map((section) => ({
    ...section,
    items: section.items.filter((item) => allowsDeploymentMode(item.modes, mode) && can(item.permission)),
  })).filter((section) => section.items.length > 0)
}
