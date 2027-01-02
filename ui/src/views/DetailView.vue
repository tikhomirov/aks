<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowRight, Check, ChevronLeft, ChevronRight, Clipboard, Clock3, MessageSquare } from 'lucide-vue-next'
import { api, date, detail, field, filter, labels, link, message, notify, projectKey, refresh, resource,
  types, type EventRow, type Memory, type Project, type Session, type Turn } from '../shared'
import State from '../components/State.vue'
import Status from '../components/Status.vue'
import TaskDetail from '../components/TaskDetail.vue'

const open = field('open')
const id = field('id')
const code = encodeURIComponent(id)
const offset = computed(() => Math.max(0,Number(field('turn')) || 0))
interface Details { project?:Project; events?:EventRow[]; session?:Session; turns?:Turn[]; memory?:Memory; total?:number }
const {data,error,loading,reload} = resource(signal=>{
  if (open==='task') return Promise.resolve<Details>({})
  const path = open==='project'?'projects/'+code+'/timeline':open==='session'?'sessions/'+code:'memory/'+code
  return api<Details>(path,{offset:offset.value,limit:40},undefined,signal)
},()=>offset.value)
const memory = computed(()=>data.value?.memory)
const item = computed(()=>data.value?.project)
const busy = ref(false)
const warning = ref('')
const roles:Record<string,string> = {assistant:'Ассистент',user:'Пользователь',system:'Система',tool:'Инструмент'}
function memoryExpiry(value:unknown) {
  if (value===null || value===undefined) return 'Не задан'
  if (typeof value!=='number' || !Number.isFinite(value)) return 'Нет данных'
  const expiry = new Date(value)
  if (!Number.isFinite(expiry.getTime())) return 'Нет данных'
  return expiry.toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'})
}
async function review(accept:boolean) {
  if (busy.value || !memory.value) return
  if (!accept && !window.confirm('Отклонить предложение и перенести запись в архив?')) return
  if (accept && memory.value.supersedes_title && !window.confirm('Подтвердить замену предыдущей записи?')) return
  busy.value=true
  warning.value=''
  try {
    await api('proposed/'+code+(accept?'/accept':'/reject'),{},{})
    notify(accept?'Запись принята':'Запись перенесена в архив')
    refresh()
  } catch(e) { warning.value=message(e) }
  finally { busy.value=false }
}
async function copy() {
  try { await navigator.clipboard.writeText(memory.value!.body);notify('Текст скопирован') }
  catch { notify('Нет доступа к буферу обмена') }
}
watch(offset,()=>window.scrollTo(0,0))
</script>
<template>
  <State :loading="loading && (open==='session' || !data)" :error="error" @retry="reload">
    <TaskDetail v-if="open==='task'" :id="id"/>
    <section v-else-if="memory" class="panel stack">
      <div class="spread">
        <span class="line"><Status :value="memory.status"/>m_{{ memory.id }} · {{ types[memory.type] }}</span>
        <button class="icon" title="Скопировать текст" aria-label="Скопировать текст" @click="copy"><Clipboard/></button>
      </div>
      <h1>{{ memory.title }}</h1>
      <p class="pre">{{ memory.body }}</p>
      <dl>
        <div><dt>Область</dt><dd>{{ labels[memory.scope] }} {{ memory.project_name }}</dd></div>
        <div><dt>Ключ</dt><dd>{{ memory.key }}</dd></div>
        <div><dt>Достоверность</dt><dd>{{ Math.round(memory.confidence * 100) }}%</dd></div>
        <div><dt>Обновлено</dt><dd>{{ date(memory.updated_at) }}</dd></div>
        <div><dt>Срок действия</dt><dd>{{ memoryExpiry(memory.expires_at) }}</dd></div>
        <div v-if="memory.supersedes_title"><dt>Заменяет</dt><dd>{{ memory.supersedes_title }}</dd></div>
      </dl>
      <div v-if="memory.status==='proposed'" class="line">
        <button class="btn primary" :disabled="busy" @click="review(true)"><Check/>Принять</button>
        <button class="btn reject" :disabled="busy" @click="review(false)"><X/>Отклонить</button>
      </div>
      <p v-if="warning" class="error" role="alert">{{ warning }}</p>
    </section>
    <div v-else-if="item" class="stack">
      <section class="panel">
        <div class="panel-head"><h1>{{ item.name }}</h1>
          <RouterLink class="btn primary" :to="link('overview',{project:projectKey(item)})">Выбрать проект <ArrowRight/></RouterLink>
        </div>
        <dl>
          <div><dt>Код</dt><dd>{{ item.code || item.id }}</dd></div>
          <div><dt>Путь</dt><dd>{{ item.path || '—' }}</dd></div>
          <div><dt>Домены</dt><dd>{{ item.domains.join(', ') || '—' }}</dd></div>
          <div><dt>Разделы</dt><dd class="line wrap">
            <RouterLink class="text-link" :to="link('tasks',{project:projectKey(item)})">Задачи · {{ item.tasks.total }}</RouterLink>
            <RouterLink class="text-link" :to="link('memory',{project:projectKey(item)})">Память · {{ item.memory.active || 0 }}</RouterLink>
            <RouterLink class="text-link" :to="link('graph',{project:projectKey(item)})">Граф знаний</RouterLink>
            <RouterLink class="text-link" :to="link('settings',{project:projectKey(item)})">Модули</RouterLink>
          </dd></div>
        </dl>
      </section>
      <section class="panel">
        <div class="panel-head"><h2><span class="tile"><Clock3/></span>События проекта</h2></div>
        <RouterLink v-for="e in data?.events" class="list-row" :key="e.kind+e.id" :to="detail(e.kind,e.id)">
          <small class="muted">{{ date(e.at) }}</small><span class="clamp">{{ e.title }}</span>
        </RouterLink>
        <State v-if="!data?.events?.length" empty="Событий пока нет"/>
      </section>
    </div>
    <section v-else-if="data?.session" class="panel">
      <h1>{{ data.session.title || data.session.id }}</h1>
      <p class="muted">{{ data.session.agent }} · {{ data.session.model || '—' }} · {{ date(data.session.started_at || data.session.created_at) }}</p>
      <div v-if="data.total && data.total>40" class="line pager">
        <button class="icon" :disabled="!offset" aria-label="Ранее" @click="filter({turn:offset-40,page:field('page')||undefined})"><ChevronLeft/></button>
        {{ offset+1 }}–{{ Math.min(offset+40,data.total) }} из {{ data.total }}
        <button class="icon" :disabled="offset+40>=data.total" aria-label="Далее" @click="filter({turn:offset+40,page:field('page')||undefined})"><ChevronRight/></button>
      </div>
      <article v-for="t in data.turns" :key="t.id">
        <div class="line"><MessageSquare/><b>{{ roles[t.role] || t.role }}</b><small class="muted">{{ date(t.ts) }}</small></div>
        <p class="pre">{{ t.text }}</p>
      </article>
      <State v-if="!data.turns?.length" empty="В сессии нет сообщений"/>
    </section>
  </State>
</template>
<style scoped>
.list-row small {flex:none}
.list-row:hover {color:var(--link)}
article { padding-block:22px;border-top:1px solid var(--line);margin-top:16px }
article .pre {margin-top:12px}
h1+p {margin-top:10px}
</style>
