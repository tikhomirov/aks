<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch, watchEffect } from 'vue'
import { ArrowLeft, CirclePlus, Menu, RefreshCw, Search, SlidersVertical } from 'lucide-vue-next'
import { api, field, filter, link, overview, overviewQueryKey, overviewResultKey, overviewScopeKey, overviewScopeResultKey, page, pages, project, projects, refresh, resource,
  route, selected, toast, type Overview, type Project } from './shared'
import Navigation from './components/Navigation.vue'
import SearchDialog from './components/SearchDialog.vue'
import State from './components/State.vue'
import OverviewView from './views/OverviewView.vue'
import TasksView from './views/TasksView.vue'
import ProjectsView from './views/ProjectsView.vue'
import MemoryView from './views/MemoryView.vue'
import HistoryView from './views/HistoryView.vue'
import StrategyView from './views/StrategyView.vue'
import SkillsView from './views/SkillsView.vue'
import DiagnosticsView from './views/DiagnosticsView.vue'
import SettingsView from './views/SettingsView.vue'
import IntegrationsView from './views/IntegrationsView.vue'
import GraphView from './views/GraphView.vue'
import CreateView from './views/CreateView.vue'
import DetailView from './views/DetailView.vue'

const views = {overview:OverviewView,projects:ProjectsView,tasks:TasksView,strategy:StrategyView,
  memory:MemoryView,history:HistoryView,skills:SkillsView,diagnostics:DiagnosticsView,
  create:CreateView,graph:GraphView,settings:SettingsView,integrations:IntegrationsView}
const title = computed(() => pages[page.value].label)
const isDetail = computed(() => !!field('open') && !!field('id'))
const creating = computed(() => page.value === 'create')
const main = ref<HTMLElement>()
const drawer = ref<HTMLDialogElement>()
const searching = ref(false)
const { data:meta,error,loading,reload } = resource(async signal => {
  const key = overviewQueryKey.value
  const scopeKey = overviewScopeKey.value
  const [list,stats] = await Promise.all([
    api<{projects:Project[]}>('projects',{},undefined,signal),
    api<Overview>('overview',{project:project.value,days:field('days','14'),event:field('event')},undefined,signal),
  ])
  return {list,stats,key,scopeKey}
}, () => overviewQueryKey.value)
watch(meta, value => {
  if (value) {
    projects.value = value.list.projects
    overview.value = value.stats
    overviewResultKey.value = value.key
    overviewScopeResultKey.value = value.scopeKey
  }
})
watchEffect(() => {
  document.title = [field('id'), title.value,'AKS'].filter(Boolean).join(' · ')
})
watch(route, () => { drawer.value?.close(); searching.value = false })
function shortcut(e:KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
    e.preventDefault()
    searching.value = true
  }
}
onMounted(() => document.addEventListener('keydown',shortcut))
onUnmounted(() => document.removeEventListener('keydown',shortcut))
</script>
<template>
  <a class="skip" href="#main" @click.prevent="main?.focus()">К содержимому</a>
  <aside class="sidebar"><Navigation/></aside>
  <dialog ref="drawer" class="drawer" @click.self="drawer?.close()"><Navigation @close="drawer?.close()"/></dialog>
  <main ref="main" id="main" tabindex="-1">
    <div :class="['workspace',{narrow:creating && !isDetail}]">
      <header class="topbar">
        <button class="icon mobile" aria-label="Меню" @click="drawer?.showModal()"><Menu/></button>
        <RouterLink v-if="isDetail || creating" class="back" :to="isDetail ? {name:page,query:{...route.query,open:undefined,id:undefined,turn:undefined}} : link('overview')">
          <ArrowLeft/>{{ isDetail ? 'Назад · ' + title : 'Вернуться к обзору' }}
        </RouterLink>
        <template v-else>
          <h1>{{ title }}</h1>
          <button class="tile refresh" title="Обновить данные" aria-label="Обновить данные" :disabled="loading" @click="refresh"><RefreshCw :class="{spin:loading}"/></button>
          <button v-if="selected" class="scope truncate" title="Снять фильтр проекта" @click="filter({project:undefined})">{{ selected.code || selected.name }} ×</button>
          <div class="actions">
            <button class="btn search-btn" aria-label="Поиск по AKS" title="Поиск по AKS (Ctrl + K)" @click="searching=true">
              <Search/><span>Поиск</span><SlidersVertical/>
            </button>
            <RouterLink :to="link('create', {kind:page==='tasks'?'task':page==='memory'?'memory':undefined})" class="btn primary">
              <CirclePlus/>{{ page==='tasks'?'Новая задача':page==='memory'?'Новая запись':'Создать' }}
            </RouterLink>
          </div>
        </template>
      </header>
      <State :error="error" :loading="!meta && loading" @retry="reload">
        <div v-if="project!=='all' && !selected && !loading" class="panel state">
          Проект не найден <RouterLink class="text-link" :to="link('overview',{project:undefined})">Все проекты</RouterLink>
        </div>
        <DetailView v-else-if="isDetail" :key="field('open')+field('id')"/>
        <component v-else :is="views[page]" :project="project" :key="page + project"/>
      </State>
    </div>
  </main>
  <SearchDialog v-if="searching" @close="searching=false"/>
  <div class="toast" role="status"><span v-if="toast">{{ toast }}</span></div>
</template>
