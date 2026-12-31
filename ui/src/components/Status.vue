<script setup lang="ts">
import {labels} from '../shared'
defineProps<{value?:string|null;label?:string}>()
</script>
<template>
  <span class="status" :data-status="value">{{ label || (value && (labels[value] || value)) || '—' }}</span>
</template>
