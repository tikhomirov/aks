<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, Download, ListChecks } from 'lucide-vue-next'
import { api, resource, field, project, date, detail, taskStates, labels, matches, download, filter, slice, selectedFilter, type Task } from '../shared'
import State from '../components/State.vue'
import Filters from '../components/Filters.vue'
import Status from '../components/Status.vue'
import Pager from '../components/Pager.vue'
import TaskBoard from '../components/TaskBoard.vue'
const {data,loading,error,reload} = resource(signal=>api<{items:Task[]}>('tasks',{project:project.value},undefined,signal))
const items = computed(() => (data.value?.items || []).filter(t =>
  (!field('status') || t.status===field('status')) && (!field('kind') || t.kind===field('kind')) &&
  matches(field('q'),t.description,t.id,t.assignee,t.role,t.project_name,t.project_code))
  .sort((a,b) => field('order') === 'created' ? b.created_at-a.created_at : b.updated_at-a.updated_at))
const board = computed(()=>field('view')==='board')
function contextLabel(t:Task) {
  if (project.value !== 'all') return ''
  const code = typeof t.project_code === 'string' ? t.project_code.trim() : ''
  const name = typeof t.project_name === 'string' ? t.project_name.trim() : ''
  return code || name
}
function setBoard(enabled:boolean) {
  filter({view:enabled?'board':undefined,page:field('page')||undefined})
}
function save() {
  download('tasks',[['ID','Задача','Проект','Исполнитель','Статус','Обновлено'],...items.value.map(t=>[t.id,t.description,t.project_name,t.assignee,labels[t.status],date(t.updated_at)])])
}
</script>
<template>
  <div class="stack">
    <Filters placeholder="Задача, ID или исполнитель…">
      <select aria-label="Статус задачи" :value="field('status')" @change="selectedFilter('status',$event)">
        <option value="">Все статусы</option>
        <option v-for="(label,s) in taskStates" :key="s" :value="s">{{ label }}</option>
      </select>
      <select aria-label="Тип задачи" :value="field('kind')" @change="selectedFilter('kind',$event)">
        <option value="">Все типы</option>
        <option v-for="type in ['code','docs','non-code']" :key="type" :value="type">{{ labels[type] }}</option>
      </select>
    </Filters>
    <State :loading="loading && !data" :error="error" @retry="reload">
      <section class="panel">
        <div class="panel-head">
          <div class="line"><h2><span class="tile"><ListChecks/></span>Задачи</h2><span class="small muted">{{ items.length }}</span></div>
          <div class="actions">
            <button class="icon" title="Скачать CSV" aria-label="Скачать задачи" :disabled="!items.length" @click="save"><Download/></button>
            <div class="segments"><button :aria-pressed="!field('order')" @click="filter({order:undefined})">По обновлению</button>
              <button :aria-pressed="!!field('order')" @click="filter({order:'created'})">По созданию</button>
            </div>
          </div>
        </div>
        <div class="board-controls">
          <div class="segments" role="group" aria-label="Вид задач">
            <button :aria-pressed="!board" @click="setBoard(false)">Список</button>
            <button :aria-pressed="board" @click="setBoard(true)">Доска</button>
          </div>
        </div>
        <TaskBoard v-if="board" :items="items" :page-items="slice(items)"/>
        <table v-else class="responsive">
          <thead><tr><th style="width:12%">ID</th><th>Название</th><th style="width:15%">Исполнитель</th><th style="width:20%">Статус</th><th style="width:15%">{{ field('order')?'Создана':'Обновлена' }}</th><th style="width:4%"></th></tr></thead>
          <tbody><tr v-for="t in slice(items)" :key="t.id">
            <td>{{ t.id }}</td><td><RouterLink class="row-link" :to="detail('task',t.id)">{{ t.description }}</RouterLink><small v-if="contextLabel(t)" class="project-context muted">{{ contextLabel(t) }}</small></td>
            <td class="muted">{{ t.assignee || t.role || '—' }}</td>
            <td><Status :value="t.status"/></td>
            <td>{{ date(field('order')?t.created_at:t.updated_at,false) }}</td><td class="end"><ChevronRight/></td>
          </tr></tbody>
        </table>
        <State v-if="!items.length" empty="Подходящих задач пока нет"/>
        <Pager :total="items.length"/>
      </section>
    </State>
  </div>
</template>
<style scoped>
.board-controls { margin-bottom:16px }
.project-context { display:block; margin-top:4px; overflow-wrap:anywhere; word-break:break-word }
</style>
