<script setup lang="ts">
import { useRouter } from 'vue-router'
import StatePanel from '../components/StatePanel.vue'

const router = useRouter()
</script>

<template>
  <div class="not-found-card">
    <StatePanel
      type="empty"
      icon="fileXmark"
      title="页面不存在"
      description="这个地址可能已经移动，或从未存在。"
      action-label="返回总览"
      @action="router.replace('/')"
    />
  </div>
</template>
