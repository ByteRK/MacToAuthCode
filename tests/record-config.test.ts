import { describe, expect, it } from 'vitest'
import {
  AUDIT_ACTIONS,
  RECORD_RENDERERS,
  RECORD_RESOURCES,
  recordSchemaResponse,
} from '../shared/record-config.js'

describe('shared record metadata', () => {
  it('keeps allocation, code and log metadata in one serialisable schema', () => {
    const schema = recordSchemaResponse()
    expect(schema.version).toBe(1)
    expect(Object.keys(schema.resources)).toEqual(['allocations', 'codes', 'logs'])
    for (const resource of Object.values(schema.resources)) {
      expect(resource.columns.length).toBeGreaterThan(2)
      expect(resource.filters.length).toBeGreaterThan(0)
      expect(resource.detailFields.length).toBeGreaterThan(2)
      expect(resource.exportFields.length).toBeGreaterThan(2)
      if (resource === schema.resources.codes) expect(resource.formFields?.length).toBeGreaterThan(2)
      if (resource === schema.resources.logs) {
        expect(resource.batchDetailFields?.length).toBeGreaterThan(4)
        expect(resource.batchRowColumns?.length).toBeGreaterThan(2)
      }
    }
  })

  it('uses only registered renderer keys and unique field keys per context', () => {
    const allowed = new Set<string>(RECORD_RENDERERS)
    for (const resource of Object.values(RECORD_RESOURCES)) {
      for (const field of [...resource.columns, ...resource.detailFields, ...(resource.batchDetailFields ?? []), ...(resource.batchRowColumns ?? [])]) {
        expect(allowed.has(field.renderer ?? 'text'), `${resource.key}.${field.key} renderer`).toBe(true)
      }
      for (const [name, fields] of [
        ['columns', resource.columns],
        ['detailFields', resource.detailFields],
        ['exportFields', resource.exportFields],
      ] as const) {
        expect(new Set(fields.map((field) => field.key)).size, `${resource.key}.${name}`).toBe(fields.length)
      }
    }
  })

  it('exposes action labels centrally and hides retired actions from filters only', () => {
    expect(AUDIT_ACTIONS.find((item) => item.key === 'imported')?.label).toBe('导入批次')
    expect(AUDIT_ACTIONS.find((item) => item.key === 'migrated')?.filterable).toBe(false)
    expect(AUDIT_ACTIONS.find((item) => item.key === 'migrated')?.label).toBe('数据迁移')
    expect(new Set(AUDIT_ACTIONS.map((item) => item.key)).size).toBe(AUDIT_ACTIONS.length)
  })

  it('covers every export field with a path and meaningful label', () => {
    for (const resource of Object.values(RECORD_RESOURCES)) {
      for (const field of resource.exportFields) {
        expect(field.label.length).toBeGreaterThan(0)
        expect(field.path ?? field.key).toBeTruthy()
      }
    }
  })
})
