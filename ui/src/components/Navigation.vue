<script setup lang="ts">
import { ChevronsUpDown, Folders, X } from 'lucide-vue-next'
import { link, overview, page, pages, project, projectKey, projects, router, selected, type Page } from '../shared'
import { computed } from 'vue'

defineEmits(['close'])
const groups: {label:string; items:Page[]}[] = [
  { label:'Рабочая область', items:['overview','projects','tasks','strategy','memory','history','skills','graph','create'] },
  { label:'Система', items:['settings','integrations','diagnostics'] },
]
const counts = computed<Record<string,number|undefined>>(() => ({
  tasks:overview.value?.taskStatuses.in_progress, memory:overview.value?.totals.proposed,
}))
function switchProject(event:Event) {
  const value = (event.target as HTMLSelectElement).value
  router.push(link(page.value === 'create' ? 'overview' : page.value, {project:value==='all'?undefined:value}))
}
</script>

<template>
  <div class="navigation">
    <div class="brand">
      <RouterLink :to="link('overview')" class="line" translate="no">
        <img src="/assets/aks.svg" alt="" width="38" height="38">
        <span>AKS<small>Agent Knowledge System</small></span>
      </RouterLink>
      <button class="icon mobile" aria-label="Закрыть меню" @click="$emit('close')"><X/></button>
    </div>
    <nav aria-label="Главное меню">
      <section v-for="group in groups" :key="group.label">
        <div class="caption">{{ group.label }}</div>
        <RouterLink v-for="id in group.items" :key="id" :to="link(id)">
          <component :is="pages[id].icon"/>{{ pages[id].label }}
          <span v-if="counts[id]" class="count" :title="id==='tasks'?'В работе':'На проверке'">{{ counts[id] }}</span>
        </RouterLink>
      </section>
    </nav>
    <div class="switcher">
      <label class="line">
        <span class="project-avatar"><Folders/></span>
        <span class="truncate">{{ selected?.name || 'Все проекты' }}</span>
        <ChevronsUpDown/>
        <select aria-label="Текущий проект" :value="project" @change="switchProject">
          <option value="all">Все проекты</option>
          <option v-for="p in projects" :key="p.id" :value="projectKey(p)">{{ p.code ? p.code + ' · ' : '' }}{{ p.name }}</option>
        </select>
      </label>
    </div>
  </div>
</template>
