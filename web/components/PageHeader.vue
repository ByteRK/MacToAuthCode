<script setup lang="ts">
import AppIcon from './AppIcon.vue'
import type { AppIconName } from './icons'

defineProps<{
  title: string
  description?: string
  eyebrow?: string
  icon?: AppIconName
}>()
</script>

<template>
  <header class="page-header">
    <div class="page-header__copy">
      <div v-if="eyebrow" class="page-header__eyebrow">
        <AppIcon v-if="icon" :name="icon" size="xs" />
        {{ eyebrow }}
      </div>
      <h1>{{ title }}</h1>
      <p v-if="description" class="page-header__meta">{{ description }}</p>
    </div>
    <div v-if="$slots.actions" class="page-actions">
      <slot name="actions" />
    </div>
  </header>
</template>
