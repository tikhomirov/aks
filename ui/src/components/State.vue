<script setup lang="ts">
import { CircleAlert, Inbox, RotateCw } from 'lucide-vue-next'
defineProps<{error?:string;loading?:boolean;empty?:string}>()
defineEmits(['retry'])
</script>
<template>
  <div v-if="error" class="panel state" role="alert">
    <CircleAlert/>{{ error }}<button class="btn" @click="$emit('retry')"><RotateCw/>Повторить</button>
  </div>
  <div v-else-if="loading" class="panel skeleton" role="status"><span class="sr">Загрузка…</span><i/><i/><i/><i/></div>
  <div v-else-if="empty" class="state" role="status"><Inbox/>{{ empty }}<slot name="action"/></div>
  <slot v-else/>
</template>
