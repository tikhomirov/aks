<script setup lang="ts">
import { Search, SlidersVertical } from 'lucide-vue-next'
import { field, filter, link, page, router } from '../shared'
import { ref, watch, onUnmounted } from 'vue'
defineProps<{placeholder:string}>()
const q = ref(field('q'))
let timer:number
watch(() => field('q'),value => { clearTimeout(timer); q.value = value })
function search() {
  clearTimeout(timer)
  filter({q:q.value.trim() || undefined})
}
function reset() {
  clearTimeout(timer)
  q.value = ''
  router.replace(link(page.value))
}
onUnmounted(() => clearTimeout(timer))
function queue() { clearTimeout(timer); timer=window.setTimeout(search,260) }
</script>
<template>
  <section class="panel">
    <div class="panel-head"><h2><span class="tile"><SlidersVertical/></span>Фильтры</h2>
      <button class="text-link" @click="reset">Сбросить всё</button>
    </div>
    <form class="filters" @submit.prevent="search">
      <label class="query"><Search/><input v-model="q" name="q" type="search" :placeholder="placeholder" :aria-label="placeholder" @input="queue"></label>
      <slot/>
    </form>
  </section>
</template>
