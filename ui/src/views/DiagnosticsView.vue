<script setup lang="ts">
import { computed } from 'vue'
import { Activity, ClipboardCheck, Download, RefreshCw, Search } from 'lucide-vue-next'
import State from '../components/State.vue'
import Status from '../components/Status.vue'
import Pager from '../components/Pager.vue'
import { api, date, download, field, filter, labels, link, matches, num, perPage, resource } from '../shared'

interface Check { name:string; status:'error'|'warn'|'ok'; detail:string }
interface Health {
  generatedAt:number; errors:number; warnings:number; checks:Check[]
  queue:{conflicts:number}; project:{code?:string;name:string}|null
}

const props = defineProps<{project:string}>()
const {data,error,loading,reload} = resource(signal => api<Health>('health',{project:props.project},undefined,signal))
const groups = { import:'Импорт истории', project:'Проект', system:'Система' }
const names:Record<string,string> = {
  node:'Node.js', 'sqlite-fts5':'Полнотекстовый поиск SQLite', config:'Настройки AKS',
  'db-memory':'База памяти', 'db-history':'База истории', 'skills-active':'Активные навыки',
  retention:'Срок хранения', 'private-patterns':'Скрытие личных данных', bootstrap:'Начальный контекст',
  routing:'Маршрутизация', timers:'Фоновые задания', agents:'Адаптеры агентов', 'agent-logs':'Журналы агентов',
  'claude-plugin':'Плагин Claude', 'claude-runtime':'Среда Claude', 'claude-archive':'Архив Claude', 'claude-mcp':'MCP Claude',
  project:'Проект', 'project-numbering':'Нумерация задач', 'project-code':'Код проекта',
  'project-agents':'Инструкции агентов', 'project-index':'Индекс проекта', 'project-tasks':'Задачи',
  'project-quality':'Критерии качества', 'project-handoff':'Передача задач', 'project-knowledge':'База знаний',
  'project-agents-size':'Размер инструкций', 'project-legacy-layout':'Структура проекта',
}
const messages:Record<string,string> = {
  'no successful import recorded':'Успешных импортов пока нет',
  'adapters not configured':'Адаптеры не настроены',
  'runtime not active':'Не запущен',
  'runtime still active: possible double context injection':'Запущен, возможна двойная загрузка контекста',
  'none configured (built-in redaction only)':'Используются встроенные правила',
  available:'Доступен', disabled:'Отключено',
}
function category(name:string) {
  if (name.startsWith('ingest-')) return 'import'
  return name.startsWith('project') ? 'project' : 'system'
}
function describe(check:Check) {
  if (check.name === 'project' && check.status === 'ok' && data.value?.project) {
    return [data.value.project.name,data.value.project.code].filter(Boolean).join(' · ')
  }
  if (check.name.startsWith('ingest-')) {
    const success = check.detail.match(/^last success: ([\dT.:Z-]+)(?: \(stale: (\d+)h > \d+h\))?$/)
    if (success) {
      const stamp = date(Date.parse(success[1]))
      return success[2] ? `Последний импорт ${stamp} · прошло ${success[2]} ч` : `Последний импорт ${stamp}`
    }
  }
  return messages[check.detail] || check.detail
    .replace(/^(\d+) entries, (\d+) proposed, (\d+) KB$/, 'Записей · $1, на проверке · $2, объём · $3 КБ')
    .replace(/^(\d+) entries, (\d+) KB$/, 'Сообщений · $1, объём · $2 КБ')
    .replace(/^effective (\d+) days$/, '$1 дн.')
    .replace(/^(\d+) tokens \(limit (\d+)\)$/, 'Токенов · $1 из $2')
    .replace(/^(\d+) lines \(limit (\d+)\)$/, 'Строк · $1 из $2')
    .replace(/^next (\d+), highest task (\d+)$/, 'Следующий номер · $1, последний · $2')
    .replace(/^(\d+\/\d+) installed$/, 'Установлено · $1') || '—'
}
function title(name:string) {
  return name.startsWith('ingest-') ? 'Импорт · ' + name.slice(7) : names[name] || name
}
const totals = computed(() => {
  const count = data.value?.checks.length || 0
  const errors = data.value?.errors || 0
  const warnings = data.value?.warnings || 0
  return [
    {key:'',label:'Все проверки',value:count},
    {key:'error',label:'Ошибки',value:errors},
    {key:'warn',label:'Предупреждения',value:warnings},
    {key:'ok',label:'В норме',value:count-errors-warnings},
  ]
})
const rank = {error:0,warn:1,ok:2}
const checks = computed(() => (data.value?.checks || []).filter(row =>
  (!field('status') || row.status === field('status')) &&
  (!field('group') || category(row.name) === field('group')) &&
  matches(field('q'),row.name,title(row.name),describe(row),row.detail),
).sort((a,b) => rank[a.status] - rank[b.status]))
const start = computed(() => (Math.max(1,Number(field('page')) || 1) - 1) * perPage.value)
function reset() { filter({q:undefined,status:undefined,group:undefined}) }
function exportChecks() {
  download('diagnostics', [
    ['Проверка','Код','Состояние','Подробности'],
    ...checks.value.map(row => [title(row.name),row.name,labels[row.status],row.detail]),
  ])
}
</script>

<template>
  <State :loading="loading" :error="error" @retry="reload">
    <div v-if="data" class="stack">
      <section class="panel">
        <div class="panel-head">
          <h2><span class="tile"><Activity/></span>Состояние AKS</h2>
          <div class="line wrap">
            <small class="muted">Обновлено {{ date(data.generatedAt) }}</small>
            <button class="btn compact" @click="reload"><RefreshCw/>Проверить</button>
          </div>
        </div>
        <div class="metrics" role="group" aria-label="Статус проверки">
          <button v-for="item in totals" :key="item.key" :aria-pressed="field('status') === item.key"
            @click="filter({status:item.key || undefined})">
            <span>{{ item.label }}</span>
            <strong><i v-if="item.key" class="dot" :data-status="item.key"/>{{ num(item.value) }}</strong>
          </button>
        </div>
        <div class="spread small muted context">
          <span v-if="data.project">Проект · {{ data.project.code || data.project.name }}</span>
          <span :class="{error:data.queue.conflicts>0}">Конфликты памяти · {{ num(data.queue.conflicts) }}</span>
          <RouterLink class="text-link" :to="link('integrations')">Интеграции и агенты</RouterLink>
        </div>
      </section>
      <section class="panel">
        <div class="panel-head">
          <h2><span class="tile"><ClipboardCheck/></span>Проверки <span class="muted small">{{ num(checks.length) }}</span></h2>
          <button class="btn compact" :disabled="!checks.length" @click="exportChecks"><Download/>CSV</button>
        </div>
        <div class="filters">
          <label class="query">
            <Search/>
            <input type="search" name="q" :value="field('q')" placeholder="Поиск по проверкам…" aria-label="Поиск по проверкам"
              @input="filter({q:($event.target as HTMLInputElement).value || undefined})">
          </label>
          <select aria-label="Категория проверок" :value="field('group')" @change="filter({group:($event.target as HTMLSelectElement).value || undefined})">
            <option value="">Все категории</option>
            <option v-for="(label,id) in groups" :key="id" :value="id">{{ label }}</option>
          </select>
          <button v-if="field('q') || field('status') || field('group')" class="text-link" @click="reset">Сбросить фильтры</button>
        </div>
        <State :empty="!checks.length ? 'Проверок с такими параметрами нет' : ''">
          <table class="responsive" aria-label="Результаты диагностики">
            <thead><tr><th>Проверка</th><th>Состояние</th><th>Подробности</th></tr></thead>
            <tbody><tr v-for="(row,i) in checks.slice(start,start+perPage)" :key="row.name + i">
              <td>
                <RouterLink v-if="category(row.name) === 'import'" class="text-link" :to="link('history',{agent:row.name.slice(7)})">{{ title(row.name) }}</RouterLink>
                <strong v-else>{{ title(row.name) }}</strong>
                <small class="muted" v-if="title(row.name)!==row.name">{{ row.name }}</small>
              </td>
              <td><Status :value="row.status"/></td>
              <td class="muted" :title="row.detail">{{ describe(row) }}</td>
            </tr></tbody>
          </table>
        </State>
        <Pager :total="checks.length"/>
      </section>
    </div>
  </State>
</template>

<style scoped>
.metrics { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px }
.metrics button { background:var(--bg); border:1px solid transparent; border-radius:9px; text-align:left; padding:15px; color:var(--muted) }
.metrics button:hover { border-color:var(--border) }
.metrics button[aria-pressed=true] { border-color:var(--link); background:var(--hover) }
.metrics strong { display:flex; align-items:center; gap:9px; color:var(--ink); margin-top:5px; font-size:26px }
.metrics .dot { background:var(--dot) }
.context { margin-top:18px }
.filters { margin-bottom:18px }
th:first-child { width:32% }
th:nth-child(2) { width:150px }
td small { display:block }
@media(max-width:760px) {
  .metrics { grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px }
  .metrics button { padding:10px; font-size:13px }
  .metrics strong { font-size:22px }
  .responsive td:first-child { flex:1; min-width:110px; color:var(--ink) }
  .responsive td:last-child { width:100% }
}
</style>
