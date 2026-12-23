<script setup lang="ts">
import type { FormFieldDef } from '../../shared/record-config'

const props = withDefaults(
  defineProps<{
    fields: FormFieldDef[]
    model: Record<string, any>
    original?: Record<string, any> | null
    errors?: Record<string, string>
    disabled?: boolean
  }>(),
  { original: null, errors: () => ({}), disabled: false },
)

const emit = defineEmits<{ change: [key: string, value: unknown] }>()

function setField(field: FormFieldDef, value: unknown) {
  props.model[field.key] = value
  emit('change', field.key, value)
}

function isChanged(field: FormFieldDef) {
  return Boolean(props.original) && props.model[field.key] !== props.original?.[field.key]
}

function spanClass(field: FormFieldDef) {
  return field.span === 2 || field.kind === 'json' || field.kind === 'textarea' ? 'span-2' : ''
}
</script>

<template>
  <el-form label-position="top" class="schema-form" @submit.prevent>
    <div class="form-grid">
      <el-form-item
        v-for="field in fields"
        :key="field.key"
        :label="field.label"
        :required="field.required"
        :class="[spanClass(field), { 'field-changed': isChanged(field) }]"
      >
        <el-input
          v-if="field.kind === 'text'"
          :model-value="model[field.key] ?? ''"
          :placeholder="field.placeholder"
          :maxlength="field.maxLength"
          :disabled="disabled"
          :aria-label="field.label"
          autocomplete="off"
          @update:model-value="setField(field, $event)"
        />
        <el-input
          v-else-if="field.kind === 'textarea' || field.kind === 'json'"
          :model-value="model[field.key] ?? ''"
          :placeholder="field.placeholder"
          :maxlength="field.maxLength"
          :disabled="disabled"
          :aria-label="field.label"
          :rows="field.rows ?? (field.kind === 'json' ? 8 : 4)"
          :class="{ 'is-code-input': field.kind === 'json' }"
          type="textarea"
          @update:model-value="setField(field, $event)"
        />
        <el-select
          v-else-if="field.kind === 'select'"
          :model-value="model[field.key] ?? ''"
          :placeholder="field.placeholder ?? field.label"
          :disabled="disabled"
          :aria-label="field.label"
          @update:model-value="setField(field, $event)"
        >
          <el-option v-for="option in field.options ?? []" :key="option.value" :label="option.label" :value="option.value" />
        </el-select>
        <el-input-number
          v-else-if="field.kind === 'number'"
          :model-value="Number(model[field.key] ?? 0)"
          :disabled="disabled"
          :aria-label="field.label"
          :controls="false"
          @update:model-value="setField(field, $event)"
        />
        <div v-if="errors[field.key]" class="field-error" role="alert">{{ errors[field.key] }}</div>
        <div v-else-if="field.help" class="field-hint">{{ field.help }}</div>
      </el-form-item>
    </div>
  </el-form>
</template>
