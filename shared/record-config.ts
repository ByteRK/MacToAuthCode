/**
 * Single source of truth for page-facing record metadata.
 *
 * Allocation records, operation records, import batches and inventory forms read columns,
 * filters, form fields, detail fields and export columns from this file. Adding a field
 * should only require one entry here plus a renderer key (or reusing an existing renderer).
 * The server also returns these definitions from GET /api/admin/record-schema so exported
 * metadata and the UI cannot drift apart.
 */

export const RECORD_SCHEMA_VERSION = 1

export const RECORD_RENDERERS = [
  'text',
  'mono',
  'pid',
  'status',
  'license',
  'mac',
  'batch',
  'datetime',
  'number',
  'json',
  'action',
  'operationSummary',
  'batchStatus',
  'batchOutcome',
  'duration',
  'boolean',
] as const

export type CellRenderer = (typeof RECORD_RENDERERS)[number]

export interface SelectOption { label: string; value: string }

export interface FieldDef {
  key: string
  label: string
  /** Dot path into the record; defaults to `key`. */
  path?: string
  renderer?: CellRenderer
  width?: number
  minWidth?: number
  align?: 'left' | 'center' | 'right'
  sortable?: boolean
  hideOnMobile?: boolean
}

export type FilterKind = 'search' | 'select' | 'multi-select'
export type FilterOptionsSource = 'pids' | 'batches' | 'actions' | 'archives'

export interface FilterDef {
  key: string
  label: string
  kind: FilterKind
  placeholder?: string
  options?: SelectOption[]
  optionsSource?: FilterOptionsSource
  width?: number
}

export type FormFieldKind = 'text' | 'textarea' | 'json' | 'select' | 'number'

export interface FormFieldDef {
  key: string
  label: string
  kind: FormFieldKind
  placeholder?: string
  required?: boolean
  maxLength?: number
  rows?: number
  options?: SelectOption[]
  help?: string
  span?: 1 | 2
}

export type ExportFormat = 'text' | 'datetime' | 'json' | 'actionLabel' | 'batchStatus' | 'number' | 'duration'

export interface ExportFieldDef {
  key: string
  label: string
  path?: string
  format?: ExportFormat
}

export interface RecordResourceConfig {
  key: string
  title: string
  columns: FieldDef[]
  filters: FilterDef[]
  formFields?: FormFieldDef[]
  detailFields: FieldDef[]
  exportFields: ExportFieldDef[]
  batchDetailFields?: FieldDef[]
  batchRowColumns?: FieldDef[]
  batchRowFilters?: SelectOption[]
  defaultSort?: { field: string; order: 'asc' | 'desc' }
  pageSizes?: number[]
  selectable?: boolean
  sequenceWidth?: number
  emptyText?: string
  searchPlaceholder?: string
}

export type AuditActionTone = 'neutral' | 'success' | 'info' | 'warning' | 'danger'

export interface AuditActionOption {
  key: string
  label: string
  tone: AuditActionTone
  filterable?: boolean
}

export interface RecordSchemaResponse {
  version: number
  resources: Record<string, RecordResourceConfig>
  auditActions: AuditActionOption[]
}

export const AUDIT_ACTIONS: AuditActionOption[] = [
  { key: 'assigned', label: '新分配', tone: 'success' },
  { key: 'reused', label: '重复返回', tone: 'info' },
  { key: 'exhausted', label: '库存不足', tone: 'warning' },
  { key: 'distribution_stopped', label: '分发已停止', tone: 'warning' },
  { key: 'created', label: '新增', tone: 'neutral' },
  { key: 'updated', label: '编辑', tone: 'info' },
  { key: 'deleted', label: '删除', tone: 'danger' },
  { key: 'unbound', label: '解除绑定', tone: 'warning' },
  { key: 'imported', label: '导入批次', tone: 'info' },
  { key: 'adb_write_succeeded', label: 'ADB 写入成功', tone: 'success' },
  { key: 'adb_write_failed', label: 'ADB 写入失败', tone: 'danger' },
  { key: 'telnet_write_succeeded', label: 'Telnet 写入成功', tone: 'success' },
  { key: 'telnet_write_failed', label: 'Telnet 写入失败', tone: 'danger' },
  { key: 'production_counter_started', label: '启动计数', tone: 'success' },
  { key: 'production_counter_cancelled', label: '取消计数', tone: 'danger' },
  // 已移除功能只保留历史展示标签，不再作为筛选项暴露。
  { key: 'migrated', label: '数据迁移', tone: 'neutral', filterable: false },
  { key: 'production_counter_stopped', label: '关闭计数', tone: 'neutral', filterable: false },
  { key: 'production_counter_reset', label: '复位计数', tone: 'neutral', filterable: false },
]

export const AUDIT_ACTION_MAP: Record<string, AuditActionOption> = Object.fromEntries(
  AUDIT_ACTIONS.map((item) => [item.key, item]),
)

export const IMPORT_BATCH_STATUS_LABELS: Record<string, string> = {
  completed: '已完成',
  partial: '部分完成',
  failed: '失败',
  legacy: '历史导入',
}

export const IMPORT_BATCH_OUTCOME_LABELS: Record<string, string> = {
  inserted: '已导入',
  skipped: '已跳过',
  error: '失败',
}

const allocationResource: RecordResourceConfig = {
  key: 'allocations',
  title: '分配记录',
  selectable: true,
  defaultSort: { field: 'assignedAt', order: 'desc' },
  pageSizes: [20, 50, 100],
  sequenceWidth: 56,
  emptyText: '暂无符合条件的分配记录',
  searchPlaceholder: '搜索 PID / DID / MAC / 批次 / 载荷',
  columns: [
    { key: 'pid', label: 'PID', renderer: 'pid', minWidth: 154, sortable: true },
    { key: 'did', label: 'DID', renderer: 'mono', minWidth: 144, sortable: true },
    { key: 'assignedMac', label: 'MAC', renderer: 'mac', minWidth: 154, hideOnMobile: true },
    { key: 'license', label: 'License', renderer: 'license', minWidth: 140, hideOnMobile: true },
    { key: 'sourceBatch', label: '批次', renderer: 'batch', minWidth: 116, sortable: true, hideOnMobile: true },
    { key: 'assignedAt', label: '分配时间', renderer: 'datetime', minWidth: 154, sortable: true },
  ],
  filters: [
    { key: 'search', label: '搜索', kind: 'search', placeholder: '搜索 PID / DID / MAC / 批次 / 载荷' },
    { key: 'pid', label: 'PID', kind: 'select', placeholder: '全部 PID', optionsSource: 'pids', width: 190 },
    { key: 'sourceBatch', label: '批次', kind: 'select', placeholder: '全部批次', optionsSource: 'batches', width: 190 },
  ],
  detailFields: [
    { key: 'pid', label: 'PID', renderer: 'pid', path: 'pid' },
    { key: 'pidRemark', label: '产品备注', renderer: 'text', path: 'pidRemark' },
    { key: 'did', label: 'DID', renderer: 'mono', path: 'did' },
    { key: 'license', label: 'License', renderer: 'license', path: 'license' },
    { key: 'assignedMac', label: '绑定 MAC', renderer: 'mac', path: 'assignedMac' },
    { key: 'sourceBatch', label: '来源批次', renderer: 'batch', path: 'sourceBatch' },
    { key: 'assignedAt', label: '分配时间', renderer: 'datetime', path: 'assignedAt' },
    { key: 'createdAt', label: '创建时间', renderer: 'datetime', path: 'createdAt' },
    { key: 'updatedAt', label: '更新时间', renderer: 'datetime', path: 'updatedAt' },
    { key: 'payload', label: '完整载荷', renderer: 'json', path: 'payload' },
  ],
  exportFields: [
    { key: 'pid', label: 'PID', path: 'pid' },
    { key: 'pidRemark', label: '产品备注', path: 'pidRemark' },
    { key: 'did', label: 'DID', path: 'did' },
    { key: 'license', label: 'License', path: 'license' },
    { key: 'assignedMac', label: '绑定 MAC', path: 'assignedMac' },
    { key: 'sourceBatch', label: '来源批次', path: 'sourceBatch' },
    { key: 'assignedAt', label: '分配时间', path: 'assignedAt', format: 'datetime' },
    { key: 'createdAt', label: '创建时间', path: 'createdAt', format: 'datetime' },
    { key: 'updatedAt', label: '更新时间', path: 'updatedAt', format: 'datetime' },
    { key: 'payload', label: '完整载荷', path: 'payload', format: 'json' },
  ],
}

const codeResource: RecordResourceConfig = {
  key: 'codes',
  title: '授权码管理',
  selectable: true,
  pageSizes: [20, 50, 100],
  sequenceWidth: 56,
  emptyText: '暂无授权码数据',
  searchPlaceholder: '搜索 DID / MAC / 载荷',
  columns: [
    { key: 'pid', label: 'PID', renderer: 'pid', minWidth: 150 },
    { key: 'did', label: 'DID', renderer: 'mono', minWidth: 150 },
    { key: 'status', label: '状态', renderer: 'status', width: 88 },
    { key: 'assignedMac', label: '绑定 MAC', renderer: 'mac', minWidth: 154, hideOnMobile: true },
    { key: 'sourceBatch', label: '批次', renderer: 'batch', minWidth: 112, hideOnMobile: true },
    { key: 'assignedAt', label: '分配时间', renderer: 'datetime', minWidth: 154, hideOnMobile: true },
  ],
  filters: [
    { key: 'search', label: '搜索', kind: 'search', placeholder: '搜索 DID / MAC / 载荷' },
    {
      key: 'status', label: '状态', kind: 'select', placeholder: '全部状态',
      options: [
        { label: '全部状态', value: 'all' },
        { label: '可分配', value: 'available' },
        { label: '已分配', value: 'assigned' },
      ],
      width: 132,
    },
    { key: 'pid', label: 'PID', kind: 'select', placeholder: '全部 PID', optionsSource: 'pids', width: 180 },
  ],
  formFields: [
    { key: 'pid', label: 'PID', kind: 'text', placeholder: '例如 P1001', required: true, span: 1 },
    { key: 'did', label: 'DID', kind: 'text', placeholder: '设备标识', required: true, span: 1 },
    { key: 'license', label: 'License', kind: 'text', placeholder: '授权码内容', required: true, span: 1 },
    { key: 'sourceBatch', label: '来源批次', kind: 'text', placeholder: '选填', span: 1 },
    { key: 'payloadText', label: '完整载荷 JSON', kind: 'json', placeholder: '{}', rows: 8, span: 2, help: '对象字段会与 DID、License 合并保存' },
  ],
  detailFields: [
    { key: 'pid', label: 'PID', renderer: 'pid', path: 'pid' },
    { key: 'did', label: 'DID', renderer: 'mono', path: 'did' },
    { key: 'license', label: 'License', renderer: 'license', path: 'license' },
    { key: 'status', label: '状态', renderer: 'status', path: 'status' },
    { key: 'assignedMac', label: '绑定 MAC', renderer: 'mac', path: 'assignedMac' },
    { key: 'sourceBatch', label: '来源批次', renderer: 'batch', path: 'sourceBatch' },
    { key: 'assignedAt', label: '分配时间', renderer: 'datetime', path: 'assignedAt' },
    { key: 'payload', label: '完整载荷', renderer: 'json', path: 'payload' },
  ],
  exportFields: [
    { key: 'pid', label: 'PID', path: 'pid' },
    { key: 'did', label: 'DID', path: 'did' },
    { key: 'license', label: 'License', path: 'license' },
    { key: 'status', label: '状态', path: 'status' },
    { key: 'assignedMac', label: '绑定 MAC', path: 'assignedMac' },
    { key: 'sourceBatch', label: '批次', path: 'sourceBatch' },
    { key: 'assignedAt', label: '分配时间', path: 'assignedAt', format: 'datetime' },
    { key: 'createdAt', label: '创建时间', path: 'createdAt', format: 'datetime' },
    { key: 'payload', label: '完整载荷', path: 'payload', format: 'json' },
  ],
}

const logResource: RecordResourceConfig = {
  key: 'logs',
  title: '操作记录',
  pageSizes: [20, 50, 100],
  sequenceWidth: 56,
  emptyText: '暂无符合条件的操作记录',
  searchPlaceholder: '搜索 PID / MAC / DID / 批次',
  columns: [
    { key: 'createdAt', label: '时间', renderer: 'datetime', minWidth: 154, sortable: true },
    { key: 'action', label: '动作', renderer: 'action', width: 110 },
    { key: 'pid', label: 'PID', renderer: 'pid', minWidth: 150 },
    { key: 'message', label: '摘要', renderer: 'operationSummary', minWidth: 240 },
    { key: 'mac', label: 'MAC', renderer: 'mac', minWidth: 154, hideOnMobile: true },
    { key: 'clientIp', label: '来源 IP', renderer: 'mono', minWidth: 96, hideOnMobile: true },
  ],
  filters: [
    { key: 'search', label: '搜索', kind: 'search', placeholder: '搜索 PID / MAC / DID / 批次' },
    { key: 'actions', label: '动作', kind: 'multi-select', placeholder: '全部动作', optionsSource: 'actions', width: 240 },
    { key: 'archive', label: '范围', kind: 'select', placeholder: '范围', optionsSource: 'archives', width: 220 },
  ],
  detailFields: [
    { key: 'createdAt', label: '时间', renderer: 'datetime', path: 'createdAt' },
    { key: 'action', label: '动作', renderer: 'action', path: 'action' },
    { key: 'pid', label: 'PID', renderer: 'pid', path: 'pid' },
    { key: 'mac', label: 'MAC', renderer: 'mac', path: 'mac' },
    { key: 'did', label: 'DID', renderer: 'mono', path: 'did' },
    { key: 'clientIp', label: '来源 IP', renderer: 'mono', path: 'clientIp' },
    { key: 'sourceBatch', label: '来源批次', renderer: 'batch', path: 'sourceBatch' },
    { key: 'message', label: '说明', renderer: 'text', path: 'message' },
    { key: 'snapshotJson', label: '审计快照', renderer: 'json', path: 'snapshotJson' },
  ],
  batchDetailFields: [
    { key: 'sourceBatch', label: '批次', renderer: 'batch', path: 'sourceBatch' },
    { key: 'status', label: '状态', renderer: 'batchStatus', path: 'status' },
    { key: 'fileName', label: '文件', renderer: 'text', path: 'fileName' },
    { key: 'runCount', label: '导入次数', renderer: 'number', path: 'runCount' },
    { key: 'totalRows', label: '总行数', renderer: 'number', path: 'totalRows' },
    { key: 'insertedCount', label: '已导入', renderer: 'number', path: 'insertedCount' },
    { key: 'skippedCount', label: '已跳过', renderer: 'number', path: 'skippedCount' },
    { key: 'errorCount', label: '失败', renderer: 'number', path: 'errorCount' },
    { key: 'durationMs', label: '耗时', renderer: 'duration', path: 'durationMs' },
    { key: 'actor', label: '操作人', renderer: 'text', path: 'actor' },
    { key: 'firstImportedAt', label: '首次导入', renderer: 'datetime', path: 'firstImportedAt' },
    { key: 'lastImportedAt', label: '最近导入', renderer: 'datetime', path: 'lastImportedAt' },
    { key: 'legacy', label: '历史迁移', renderer: 'boolean', path: 'legacy' },
  ],
  batchRowColumns: [
    { key: 'rowNumber', label: '行号', renderer: 'number', width: 82 },
    { key: 'outcome', label: '结果', renderer: 'batchOutcome', width: 104 },
    { key: 'pid', label: 'PID', renderer: 'mono', minWidth: 140 },
    { key: 'did', label: 'DID', renderer: 'mono', minWidth: 160 },
    { key: 'reason', label: '说明', renderer: 'text', minWidth: 200 },
  ],
  batchRowFilters: [
    { label: '全部', value: 'all' },
    { label: '已导入', value: 'inserted' },
    { label: '已跳过', value: 'skipped' },
    { label: '失败', value: 'error' },
  ],
  exportFields: [
    { key: 'createdAt', label: '时间', path: 'createdAt', format: 'datetime' },
    { key: 'action', label: '动作', path: 'action', format: 'actionLabel' },
    { key: 'pid', label: 'PID', path: 'pid' },
    { key: 'pidRemark', label: '产品备注', path: 'pidRemark' },
    { key: 'mac', label: 'MAC', path: 'mac' },
    { key: 'did', label: 'DID', path: 'did' },
    { key: 'clientIp', label: '来源 IP', path: 'clientIp' },
    { key: 'sourceBatch', label: '批次', path: 'sourceBatch' },
    { key: 'message', label: '摘要', path: 'message' },
    { key: 'batchStatus', label: '批次状态', path: 'batch.status', format: 'batchStatus' },
    { key: 'batchInserted', label: '导入成功数', path: 'batch.insertedCount', format: 'number' },
    { key: 'batchSkipped', label: '跳过数', path: 'batch.skippedCount', format: 'number' },
    { key: 'batchErrors', label: '失败数', path: 'batch.errorCount', format: 'number' },
  ],
}

export const RECORD_RESOURCES: Record<string, RecordResourceConfig> = {
  allocations: allocationResource,
  codes: codeResource,
  logs: logResource,
}

export function recordSchemaResponse(): RecordSchemaResponse {
  return { version: RECORD_SCHEMA_VERSION, resources: RECORD_RESOURCES, auditActions: AUDIT_ACTIONS }
}
