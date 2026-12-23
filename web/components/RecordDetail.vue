<script setup lang="ts">
import type { FieldDef } from '../../shared/record-config'
import RecordCell from './RecordCell.vue'

defineProps<{
  fields: FieldDef[]
  record: Record<string, any>
}>()

function isWide(field: FieldDef) {
  return field.renderer === 'json' || field.key === 'message'
}
</script>

<template>
  <dl class="record-detail">
    <div v-for="field in fields" :key="field.key" class="record-detail__item" :class="{ 'is-wide': isWide(field) }">
      <dt class="record-detail__label">{{ field.label }}</dt>
      <dd class="record-detail__value">
        <RecordCell :field="field" :row="record" context="detail" />
      </dd>
    </div>
  </dl>
</template>
