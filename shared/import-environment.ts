/**
 * Import environment options and the PID suffix they apply.
 *
 * Shared by the admin page, the import API adapter and ExcelService so the selector,
 * preview duplicate checks and the final stored PID always use the same rules.
 */
export type ImportEnvironment = 'prod' | 'test' | 'dev'

export interface ImportEnvironmentOption {
  value: ImportEnvironment
  label: string
  pidSuffix: string
}

const PRODUCTION_ENVIRONMENT_OPTION: ImportEnvironmentOption = { value: 'prod', label: '正式环境', pidSuffix: '' }

export const IMPORT_ENVIRONMENT_OPTIONS: readonly ImportEnvironmentOption[] = [
  PRODUCTION_ENVIRONMENT_OPTION,
  { value: 'test', label: '测试环境', pidSuffix: '_test' },
  { value: 'dev', label: '开发环境', pidSuffix: '_dev' },
]

export const DEFAULT_IMPORT_ENVIRONMENT: ImportEnvironment = 'prod'

/** Empty/missing values default to production; unknown values are rejected with a readable error. */
export function resolveImportEnvironment(value: unknown): ImportEnvironment {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text === 'prod' || text === '正式环境') return 'prod'
  if (text === 'test' || text === '测试环境') return 'test'
  if (text === 'dev' || text === '开发环境') return 'dev'
  throw new Error('导入环境无效：仅支持 prod（正式环境）、test（测试环境）、dev（开发环境）')
}

export function importEnvironmentOption(environment: ImportEnvironment): ImportEnvironmentOption {
  return IMPORT_ENVIRONMENT_OPTIONS.find((option) => option.value === environment) ?? PRODUCTION_ENVIRONMENT_OPTION
}

export function importEnvironmentLabel(environment: ImportEnvironment): string {
  return importEnvironmentOption(environment).label
}

/** Appends the environment suffix to a non-empty PID; production keeps the original value. */
export function applyImportEnvironmentToPid(pid: string, environment: ImportEnvironment): string {
  const base = pid.trim()
  const suffix = importEnvironmentOption(environment).pidSuffix
  return base && suffix ? `${base}${suffix}` : base
}
