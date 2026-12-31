<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, FolderClosed } from 'lucide-vue-next'
import { date, detail, field, matches, projects, selected, slice, selectedFilter, link } from '../shared'
import Filters from '../components/Filters.vue'
import Pager from '../components/Pager.vue'
import State from '../components/State.vue'
const rows = computed(() => (selected.value ? [selected.value] : projects.value)
  .filter(p=>matches(field('q'),p.name,p.code,p.path,p.id,...p.domains))
  .sort((a,b)=>field('order')==='tasks'?b.tasks.total-a.tasks.total:field('order')==='name'?a.name.localeCompare(b.name):b.last_seen-a.last_seen))
</script>
<template>
  <div class="stack">
    <Filters placeholder="Название, код или путь…">
      <select :value="field('order')" aria-label="Сортировка" @change="selectedFilter('order',$event)">
        <option value="">По активности</option><option value="tasks">По числу задач</option><option value="name">По названию</option>
      </select>
      <RouterLink v-if="selected" class="text-link" :to="link('projects',{project:undefined})">Показать все проекты</RouterLink>
    </Filters>
    <section class="panel">
      <div class="panel-head"><h2><span class="tile"><FolderClosed/></span>Проекты <small class="muted">{{ rows.length }}</small></h2></div>
      <table class="responsive">
        <thead><tr><th>Название</th><th style="width:11%">Код</th><th style="width:11%">Задачи</th><th style="width:13%">В работе</th><th style="width:12%">Память</th><th style="width:16%">Активность</th><th style="width:4%"></th></tr></thead>
        <tbody><tr v-for="p in slice(rows)" :key="p.id">
          <td><RouterLink class="row-link" :to="detail('project',p.id)">{{ p.name }}</RouterLink><small class="truncate muted">{{ p.path || p.id }}</small></td>
          <td>{{ p.code || '—' }}</td><td>{{ p.tasks.total }}<span class="phone"> задач</span></td>
          <td>{{ p.tasks.byStatus.in_progress || 0 }}<span class="phone"> в работе</span></td>
          <td>{{ p.memory.active || 0 }}<span class="phone"> в памяти</span></td>
          <td>{{ date(p.last_seen,false) }}</td><td class="end"><ChevronRight/></td>
        </tr></tbody>
      </table>
      <State v-if="!rows.length" :empty="projects.length?'Проекты не найдены':'Чтобы зарегистрировать проект, выполните в его каталоге aks project init --code ABC'"/>
      <Pager :total="rows.length"/>
    </section>
  </div>
</template>
<style scoped>
@media(min-width:761px){.phone{display:none}}
</style>
