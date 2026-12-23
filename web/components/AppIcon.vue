<script setup lang="ts">
import { computed } from 'vue'
import { APP_ICONS, type AppIconName } from './icons'

const props = withDefaults(
  defineProps<{
    name: AppIconName
    size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | number
    label?: string
    spin?: boolean
    fixed?: boolean
  }>(),
  { size: 'md' },
)

const classes = computed(() => {
  const glyph = APP_ICONS[props.name] ?? 'fa-solid fa-circle-question'
  return [
    'app-icon',
    `app-icon--${typeof props.size === 'number' ? 'custom' : props.size}`,
    ...glyph.split(' '),
    props.spin ? 'fa-spin' : '',
    props.fixed ? 'fa-fw' : '',
  ]
})

const style = computed(() => (typeof props.size === 'number' ? { fontSize: `${props.size}px` } : undefined))
</script>

<template>
  <i
    :class="classes"
    :style="style"
    :aria-hidden="label ? undefined : 'true'"
    :role="label ? 'img' : undefined"
    :aria-label="label"
  />
</template>
