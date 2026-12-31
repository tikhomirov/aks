<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, ChartPie, ChevronRight, Clock3, Database, Download, FolderClosed, ListChecks, MessagesSquare } from 'lucide-vue-next'
import { overview as data, overviewQueryKey, overviewResultKey, overviewScopeKey, overviewScopeResultKey, date, detail, download, field, filter, labels, link, num, type EventRow } from '../shared'
import ActivityChart from '../components/ActivityChart.vue'
import Status from '../components/Status.vue'
import State from '../components/State.vue'

const cards = [
  {label:'Проекты',key:'projects',page:'projects',icon:FolderClosed},
  {label:'Задачи',key:'tasks',page:'tasks',icon:ListChecks},
  {label:'Записи в памяти',key:'memories',page:'memory',icon:Database},
  {label:'Сессии',key:'sessions',page:'history',icon:MessagesSquare},
] as const
const groups = [
  ['done','Выполнено','#b5de9f'], ['in_progress','В работе','#99dddc'], ['planned','В плане','#a2afe0'],
  ['blocked','Заблокировано','#e6d951'], ['not_done','Не выполнено','#dfa99e'], ['cancelled','Отменено','#c7cfd5'],
]
const stats = computed(() => {
  let total = 0
  return groups.map(([key,label,color]) => {
    const count = data.value?.taskStatuses[key] || 0
    const start = total
    total += count * 100 / (data.value?.totals.tasks || 1)
    return {key,label,color,count,segment:color+' '+start+'% '+total+'%'}
  }).filter(item=>item.count || ['done','in_progress','planned','blocked'].includes(item.key))
})
const ring = computed(() => data.value?.totals.tasks ? 'conic-gradient('+stats.value.map(s=>s.segment).join(',')+')' : 'var(--line)')
const tabs = {all:'Все',task:'Задачи',memory:'Память',session:'Сессии'}
const scopeLoading = computed(() => overviewScopeResultKey.value !== overviewScopeKey.value)
const rowsLoading = computed(() => overviewResultKey.value !== overviewQueryKey.value)
const rows = computed(() => rowsLoading.value ? [] : data.value?.recent || [])
function exportRows() {
  download('recent',[['Событие','Тип','Проект','Статус','Дата'],...rows.value.map(r=>[r.title,labels[r.kind],r.project_code || r.project_name,r.status?labels[r.status]:r.agent,date(r.at)])])
}
const eventIcons = {task:ListChecks,memory:Database,session:MessagesSquare}
function rowName(row:EventRow) {return row.kind==='task' ? row.id + ' · ' + row.title : row.title}
</script>
<template>
  <State :loading="scopeLoading">
  <div v-if="data" class="stack">
    <div class="metrics">
      <RouterLink v-for="c in cards" :key="c.key" :to="link(c.page)" class="panel metric">
        <div class="line"><span class="tile"><component :is="c.icon"/></span>{{ c.label }}</div>
        <ArrowUpRight/>
        <strong>{{ num(data.totals[c.key]) }}</strong>
      </RouterLink>
    </div>
    <div class="charts">
      <ActivityChart :series="data.series"/>
      <section class="panel statuses">
        <div class="panel-head">
          <h2><span class="tile"><ChartPie/></span>Статусы задач</h2>
          <RouterLink class="icon" :to="link('tasks')" aria-label="Открыть задачи"><ArrowUpRight/></RouterLink>
        </div>
        <div class="distribution">
          <div class="ring" :style="{background:ring}">
            <div><strong>{{ num(data.totals.tasks) }}</strong><span>Всего задач</span></div>
          </div>
          <div class="legend">
            <RouterLink v-for="s in stats" :key="s.key" :to="link('tasks',{status:s.key})" class="line">
              <span class="dot" :style="{background:s.color}"/>{{ s.label }}<b>{{ num(s.count) }}</b>
            </RouterLink>
          </div>
        </div>
      </section>
    </div>
    <section class="panel">
      <div class="panel-head">
        <h2><span class="tile"><Clock3/></span>Последние события</h2>
        <div class="actions">
          <button v-if="rows.length" class="icon" title="Скачать CSV" aria-label="Скачать события" @click="exportRows"><Download/></button>
          <div class="segments"><button v-for="(name,key) in tabs" :key="key" :aria-pressed="field('event','all')===key" @click="filter({event:key==='all'?undefined:key})">{{ name }}</button></div>
        </div>
      </div>
      <State :loading="rowsLoading" :empty="!rows.length?'Событий пока нет':''">
        <template #action><RouterLink class="text-link" :to="link('create')">Создать задачу или запись</RouterLink></template>
        <table class="responsive">
          <thead><tr><th>Название</th><th style="width:15%">Тип</th><th style="width:15%">Проект</th><th style="width:17%">Статус / агент</th><th style="width:17%">Дата</th><th style="width:4%"></th></tr></thead>
          <tbody><tr v-for="row in rows" :key="row.kind+row.id">
            <td><RouterLink :to="detail(row.kind,row.id)" class="row-link truncate" :title="rowName(row)">{{ rowName(row) }}</RouterLink></td>
            <td><span class="line"><component :is="eventIcons[row.kind]"/>{{ labels[row.kind] }}</span></td>
            <td class="muted"><span class="truncate">{{ row.project_code || row.project_name || '—' }}</span></td>
            <td><Status :value="row.status || 'session'" :label="row.agent"/></td>
            <td class="muted">{{ date(row.at) }}</td><td class="end"><ChevronRight/></td>
          </tr></tbody>
        </table>
      </State>
    </section>
  </div>
  </State>
</template>
<style scoped>
.metrics { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:var(--gap) }
.metric { position:relative; padding:clamp(18px,1.55vw,28px) var(--pad) }
.metric:hover { border-color:var(--muted) }
.metric>.line { font-size:clamp(15px,1.17vw,19px); letter-spacing:-.027em; font-weight:530; padding-right:17px }
.metric>svg { position:absolute; right:18px; top:23px; color:var(--muted); width:18px }
.metric strong,.ring strong { display:block; line-height:1.15; font-size:clamp(30px,2.38vw,42px); letter-spacing:-.045em; font-weight:590 }
.metric strong { margin-top:12px }
@media (min-width:1181px) and (max-width:1340px){.metric{padding:18px}.metric>svg{right:12px}.metric>.line{gap:8px}}
.charts { display:grid; grid-template-columns:minmax(0,1.35fr) minmax(0,1fr); gap:var(--gap) }
.statuses { display:flex; flex-direction:column; container-type:inline-size }
.distribution { display:flex; align-items:center; justify-content:space-between; gap:7%; flex:1; padding-bottom:12px }
.ring,.ring>div { display:grid; place-content:center; aspect-ratio:1; border-radius:50%; text-align:center }
.ring { width:48%; max-width:242px; place-content:normal; place-items:center; flex:none }
.ring>div { width:68%; background:var(--surface) }
.ring span { font-size:13px; color:var(--muted); margin-top:4px }
.legend { flex:auto; font-size:14px; min-width:0 }
.legend a { min-height:38px; gap:9px }
.legend a:hover { color:var(--link) }
.legend b { margin-left:auto; font-weight:590 }
@container (max-width:385px) {
  .distribution { flex-direction:column; justify-content:space-evenly; gap:20px; padding:0 }
  .ring { width:145px }
  .ring strong { font-size:24px }
  .ring span { font-size:11px }
  .legend { display:grid; grid-template-columns:1fr 1fr; gap:0 16px; width:100%; flex:none; font-size:12px }
  .legend a { min-height:30px; gap:5px }
}
@media (max-width:1180px) {
  .charts { grid-template-columns:minmax(0,1.25fr) minmax(300px,1fr) }
  .metric>svg {display:none}
  .metric>.line {padding:0; gap:8px}
}
@media (max-width:760px) {
  .charts { grid-template-columns:minmax(0,1fr) }
  .metrics { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .metric { padding:14px }
  .metric>.line { font-size:14px }
  .metric strong { font-size:27px }
  .panel-head .actions { max-width:100% }
  .actions .icon { display:none }
  .segments { width:100% }
  .segments button { padding:7px 10px }
}
</style>
