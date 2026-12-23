<script setup lang="ts">
withDefaults(
  defineProps<{
    title?: string
    description?: string
    padded?: boolean
  }>(),
  { padded: true },
)
</script>

<template>
  <section class="content-card">
    <header v-if="title || description || $slots.actions || $slots.header" class="card-head">
      <slot name="header">
        <div class="card-head__copy">
          <h2 v-if="title">{{ title }}</h2>
          <p v-if="description">{{ description }}</p>
        </div>
      </slot>
      <div v-if="$slots.actions" class="card-head__actions">
        <slot name="actions" />
      </div>
    </header>
    <div :class="padded ? 'card-body' : 'card-body--flush'">
      <slot />
    </div>
    <footer v-if="$slots.footer" class="card-foot">
      <slot name="footer" />
    </footer>
  </section>
</template>
