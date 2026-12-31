<script setup lang="ts">
import { computed } from 'vue'
import { ArrowRight, Bot, Download, GitPullRequestArrow, ListRestart, Unplug } from 'lucide-vue-next'
import State from '../components/State.vue'
import Status from '../components/Status.vue'
import Pager from '../components/Pager.vue'
import { api, date, detail, download, field, filter, labels, link, num, perPage, resource } from '../shared'

interface Account { id:string; provider:string; status:string }
interface Binding {
  id:number; tracker_id:string; project_code:string|null; project_name:string; external_key:string|null
  direction:string; last_sync_at:number|null; has_error:boolean; links:number
}
interface Entry { id:number; provider:string; project_code:string|null; task_id:string|null }
interface Integrations {
  accounts:Account[]; bindings:Binding[]
  agents:{ agent:string; sessions:number; last_activity:number }[]
  queue:Record<string,number>
  recent:(Entry & { operation:string; status:string; attempts:number; updated_at:number })[]
  conflictCount:number
  conflicts:(Entry & { field:string; type:string; created_at:number })[]
}

const props = defineProps<{project:string}>()
const {data,error,loading,reload} = resource(signal => api<Integrations>('integrations',{project:props.project},undefined,signal))
const providers:Record<string,string> = { jira:'Jira', github:'GitHub Issues', confluence:'Confluence' }
const agents:Record<string,string> = { bb:'BB', codex:'Codex', opencode:'OpenCode', 'claude-code':'Claude Code', 'claude-mem':'Claude Mem', pi:'Pi' }
const directions:Record<string,string> = { push:'Отправка',pull:'Получение',both:'В обе стороны',off:'Выключено' }
const operations:Record<string,string> = { create_issue:'Создать задачу', transition:'Сменить статус', update_fields:'Обновить поля', comment:'Добавить комментарий' }
const queueLabels = (status:string) => status === 'done' ? 'Готово' : labels[status] || status
const recent = computed(() => data.value?.recent.filter(row => !field('queue') || field('queue') === row.status) || [])
const services = computed(() => {
  const rows:{account:Account; binding?:Binding}[] = []
  for (const account of data.value?.accounts || []) {
    if (field('provider') && field('provider') !== account.provider) continue
    const bindings = data.value?.bindings.filter(binding => binding.tracker_id === account.id) || []
    if (!bindings.length) rows.push({account})
    for (const binding of bindings) rows.push({account,binding})
  }
  return rows
})
const start = computed(() => (Math.max(1, Number(field('page')) || 1) - 1) * perPage.value)

function connection(account:Account,binding?:Binding) {
  if (account.status === 'disabled') return {value:'paused',label:'Отключено'}
  if (!binding) return {value:'inactive',label:'Без проекта'}
  if (binding.has_error) return {value:'error',label:'Ошибка'}
  if (account.provider !== 'confluence' && binding.direction === 'off') return {value:'paused',label:'На паузе'}
  return {value:'active',label:'Настроено'}
}

function exportServices() {
  download('integrations', [
    ['Сервис','Аккаунт','Проект','Внешний ключ','Состояние','Связи','Синхронизация'],
    ...services.value.map(({account:a,binding:b}) => [
      providers[a.provider] || a.provider, a.id, b?.project_code || b?.project_name, b?.external_key,
      connection(a,b).label, b?.links, date(b?.last_sync_at || undefined),
    ]),
  ])
}
</script>

<template>
  <State :error="error" :loading="loading" @retry="reload">
    <div v-if="data" class="stack">
      <section class="panel">
        <div class="panel-head">
          <h2><span class="tile"><Bot/></span>Агенты</h2>
          <RouterLink class="text-link" :to="link('diagnostics',{group:'import'})">Проверить импорт <ArrowRight/></RouterLink>
        </div>
        <State :empty="!data.agents.length ? 'В истории пока нет сессий агентов' : ''">
          <table class="responsive" aria-label="История агентов">
            <thead><tr><th>Агент</th><th>Сессии</th><th>Последняя активность</th><th/></tr></thead>
            <tbody><tr v-for="row in data.agents" :key="row.agent">
              <td><RouterLink class="row-link" :to="link('history',{agent:row.agent})">{{ agents[row.agent] || row.agent }}</RouterLink></td>
              <td><span class="mobile-label">Сессии · </span>{{ num(row.sessions) }}</td>
              <td>{{ date(row.last_activity) }}</td>
              <td class="end"><span class="text-link">История <ArrowRight/></span></td>
            </tr></tbody>
          </table>
        </State>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h2><span class="tile"><Unplug/></span>Внешние сервисы</h2>
          <div class="filters" v-if="data.accounts.length">
            <select aria-label="Сервис" :value="field('provider')" @change="filter({provider:($event.target as HTMLSelectElement).value || undefined})">
              <option value="">Все сервисы</option>
              <option v-for="(label,id) in providers" :key="id" :value="id">{{ label }}</option>
            </select>
            <button class="btn compact" :disabled="!services.length" @click="exportServices"><Download/>CSV</button>
          </div>
        </div>
        <div v-if="!data.accounts.length" class="notice">
          <p>Нет подключённых сервисов</p>
          <p class="muted small">Добавьте аккаунт Jira, GitHub Issues или Confluence через <code>aks tracker add</code>.</p>
          <RouterLink v-if="project !== 'all'" class="text-link" :to="link('integrations',{project:undefined})">Все проекты</RouterLink>
        </div>
        <template v-else>
          <State :empty="!services.length ? 'Нет подключений с таким фильтром' : ''">
            <template #action><button class="btn compact" @click="filter({provider:undefined})">Все сервисы</button></template>
            <table class="responsive" aria-label="Подключения">
              <thead><tr><th>Сервис</th><th>Проект</th><th>Режим</th><th>Состояние</th><th>Синхронизация</th></tr></thead>
              <tbody><tr v-for="{account:a,binding:b} in services.slice(start,start+perPage)" :key="a.id + '-' + b?.id">
                <td><strong>{{ providers[a.provider] || a.provider }}</strong><small>{{ a.id }}</small></td>
                <td>{{ b?.project_code || b?.project_name || '—' }}<small>{{ b?.external_key }}</small></td>
                <td>{{ !b ? '—' : a.provider === 'confluence' ? 'Документы' : directions[b.direction] }}
                  <small v-if="b">Связей · {{ num(b.links) }}</small>
                </td>
                <td><Status v-bind="connection(a,b)"/></td>
                <td>{{ date(b?.last_sync_at || undefined) }}</td>
              </tr></tbody>
            </table>
          </State>
          <Pager :total="services.length"/>
        </template>
      </section>

      <section v-if="data.conflictCount" class="panel">
        <div class="panel-head">
          <h2><span class="tile"><GitPullRequestArrow/></span>Открытые конфликты</h2>
          <Status value="error" :label="num(data.conflictCount)"/>
        </div>
        <table class="responsive" aria-label="Открытые конфликты задач">
          <thead><tr><th>Задача</th><th>Сервис</th><th>Причина</th><th>Обнаружен</th></tr></thead>
          <tbody><tr v-for="row in data.conflicts" :key="row.id">
            <td><RouterLink v-if="row.task_id" class="row-link" :to="detail('task',row.task_id)">{{ row.task_id }}</RouterLink></td>
            <td>{{ providers[row.provider] || row.provider }}</td>
            <td>{{ row.type === 'remote_closed' ? 'Закрыта в трекере' : row.field === 'status' ? 'Разные статусы' : row.field === 'description' ? 'Разные описания' : row.field }}</td>
            <td>{{ date(row.created_at) }}</td>
          </tr></tbody>
        </table>
        <p v-if="data.conflictCount > data.conflicts.length" class="muted small">Показаны последние {{ data.conflicts.length }} конфликтов</p>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h2><span class="tile"><ListRestart/></span>Очередь синхронизации</h2>
          <Status v-if="!data.conflictCount" value="ok" label="Нет конфликтов"/>
        </div>
        <div class="line wrap">
          <Status v-for="(count,id) in data.queue" :key="id" :value="count ? id : undefined" :label="queueLabels(id) + ' · ' + num(count)"/>
        </div>
        <div v-if="data.recent.length" class="spread recent">
          <h3>Последние операции</h3>
          <div class="filters">
            <select aria-label="Статус последних операций" :value="field('queue')" @change="filter({queue:($event.target as HTMLSelectElement).value || undefined})">
              <option value="">Все статусы</option>
              <option v-for="(_,id) in data.queue" :key="id" :value="id">{{ queueLabels(id) }}</option>
            </select>
          </div>
        </div>
        <State v-if="data.recent.length" :empty="!recent.length ? 'Среди последних операций совпадений нет' : ''">
          <template #action><button class="btn compact" @click="filter({queue:undefined})">Все статусы</button></template>
          <table class="responsive" aria-label="Последние операции синхронизации">
            <thead><tr><th>Задача</th><th>Операция</th><th>Статус</th><th>Попытки</th><th>Обновлено</th></tr></thead>
            <tbody><tr v-for="row in recent" :key="row.id">
              <td><RouterLink v-if="row.task_id" class="row-link" :to="detail('task',row.task_id)">{{ row.task_id }}</RouterLink>
                <small>{{ providers[row.provider] || row.provider }}</small>
              </td>
              <td>{{ operations[row.operation] || row.operation }}</td>
              <td><Status :value="row.status" :label="queueLabels(row.status)"/></td>
              <td><span class="mobile-label">Попытки · </span>{{ row.attempts }}</td>
              <td>{{ date(row.updated_at) }}</td>
            </tr></tbody>
          </table>
        </State>
      </section>
    </div>
  </State>
</template>

<style scoped>
td small { display:block; color:var(--muted) }
.mobile-label { display:none }
.recent { margin:24px 0 14px }
@media(max-width:760px) {
  .mobile-label { display:inline }
  td:has(strong) { width:100%; color:var(--ink); font-size:15px }
  .end { display:none }
}
</style>
