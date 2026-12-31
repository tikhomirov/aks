<script setup lang="ts">
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
import { field, filter, perPage } from '../shared'
import { computed } from 'vue'
const props = defineProps<{total:number; size?:number}>()
const current = computed(() => Math.max(1,Number(field('page')) || 1))
const last = computed(() => Math.max(1,Math.ceil(props.total / (props.size || perPage.value))))
</script>
<template>
  <div v-if="last > 1 || current > 1" class="pager line">
    <button class="icon" aria-label="Предыдущая страница" :disabled="current <= 1" @click="filter({page:Math.min(current-1,last)})"><ChevronLeft/></button>
    {{ current }} из {{ last }}
    <button class="icon" aria-label="Следующая страница" :disabled="current >= last" @click="filter({page:current+1})"><ChevronRight/></button>
  </div>
</template>
