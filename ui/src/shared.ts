import { computed, ref, shallowRef, watch } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import { LayoutGrid, FolderClosed, ListChecks, Database, History, Layers, Waypoints,
  Goal, Activity, Unplug, Settings, CirclePlus } from 'lucide-vue-next'

export const pages = {
  overview: { label: 'Обзор', icon: LayoutGrid },
  projects: { label: 'Проекты', icon: FolderClosed },
  tasks: { label: 'Задачи', icon: ListChecks },
  strategy: { label: 'Стратегия', icon: Goal },
  memory: { label: 'Память', icon: Database },
  history: { label: 'История', icon: History },
  skills: { label: 'Навыки', icon: Layers },
  graph: { label: 'Граф знаний', icon: Waypoints },
  create: { label: 'Создать', icon: CirclePlus },
  integrations: { label: 'Интеграции', icon: Unplug },
  diagnostics: { label: 'Диагностика', icon: Activity },
  settings: { label: 'Настройки', icon: Settings },
}
export type Page = keyof typeof pages
export type Id = string | number
export type Fields = Record<string, string | number | undefined>
export interface Project {
  id: string; name: string; path: string; code: string | null; last_seen: number; domains: string[]
  memory: Record<string,number>; tasks: { total: number; byStatus: Record<string,number> }
}
export interface Task {
  id: string; project_code: string; project_id: string; project_name: string; description: string
  kind: string; role: string; assignee: string; status: string; updated_at: number; created_at: number
  revision: number; score: number | null
}
export interface Memory {
  id: number; title: string; body: string; status: string; project_code: string; project_name: string
  type: string; scope: string; key: string; updated_at: number; confidence: number; supersedes_title?: string
  expires_at?: number | null
}
export interface Session { id: string; title: string; agent: string; model: string; started_at: number; created_at: number; project_id: string }
export interface Turn { id: number; session_id: string; agent: string; role: string; text: string; ts: number }
export interface EventRow {
  id: Id; kind: 'task'|'memory'|'session'; title: string; at: number; status?: string; agent?: string
  project_code?: string; project_name?: string; detail?: string
}
export interface Day { date: string; sessions: number; tasks: number; memories: number }
export interface Overview {
  series: Day[]; totals: {projects:number; tasks:number; memories:number; sessions:number; proposed:number}
  taskStatuses: Record<string, number>; recent: EventRow[]; days: number
}
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/overview' },
    ...Object.keys(pages).map(name => ({ path: '/' + name, name, component: { render: () => null } })),
    { path: '/:pathMatch(.*)*', redirect: '/overview' },
  ],
  scrollBehavior(to, from, saved) {
    return saved || (to.name !== from.name || to.query.open !== from.query.open || to.query.page !== from.query.page ? { top: 0 } : false)
  },
})
export const route = router.currentRoute
export const page = computed(() => (route.value.name || 'overview') as Page)
export function field(key:string, fallback = '') {
  const value = route.value.query[key]
  return typeof value === 'string' && value !== '' ? value : fallback
}
export const project = computed(() => field('project','all'))
export function link(name: Page, fields: Fields = {}) {
  return { name, query: { project: project.value === 'all' ? undefined : project.value, ...fields } }
}
export function detail(open:string, id:Id) {
  return { name: page.value, query: { ...route.value.query, open, id: String(id) } }
}
export function filter(fields: Fields) {
  return router.replace({ query: { ...route.value.query, page: undefined, ...fields } })
}

export async function api<T>(path:string, params:Fields = {}, body?:unknown, signal?:AbortSignal): Promise<T> {
  const url = new URL('/api/' + path, location.origin)
  for (const [k,v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k,String(v))
  const res = await fetch(url, {
    signal, ...(body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status)
  return data
}
export const revision = ref(0)
export function refresh() { revision.value++ }
export function resource<T>(fetcher:(signal:AbortSignal)=>Promise<T>, dependencies:()=>unknown = () => null) {
  const data = shallowRef<T>()
  const error = ref('')
  const loading = ref(false)
  const retry = ref(0)
  watch([project,revision,retry,dependencies], async (_,__,cleanup) => {
    const controller = new AbortController()
    cleanup(() => controller.abort())
    loading.value = true
    error.value = ''
    try {
      const result = await fetcher(controller.signal)
      if (!controller.signal.aborted) data.value = result
    } catch (e) {
      if (!controller.signal.aborted) error.value = message(e)
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  }, {immediate:true})
  return {data,error,loading,reload: () => retry.value++}
}
export const projects = shallowRef<Project[]>([])
export const selected = computed(() => projects.value.find(p => p.code === project.value || p.id === project.value))
export const projectName = (id?:string) => projects.value.find(p => p.id === id)?.name || '—'
export const projectKey = (p:Project) => p.code || p.id
export const overview = shallowRef<Overview>()
export const overviewScopeKey = computed(() => JSON.stringify([project.value, field('days','14')]))
export const overviewScopeResultKey = ref('')
export const overviewQueryKey = computed(() => JSON.stringify([overviewScopeKey.value, field('event')]))
export const overviewResultKey = ref('')
export function message(e:unknown) { return e instanceof Error ? e.message : String(e) }
export const toast = ref('')
let timer: number
export function notify(text:string) {
  toast.value = text
  window.clearTimeout(timer)
  timer = window.setTimeout(() => {toast.value = ''},4500)
}
export const taskStates:Record<string,string> = {
  in_progress:'В работе', planned:'В плане', blocked:'Заблокирована', done:'Выполнена',
  not_done:'Не выполнена', cancelled:'Отменена',
}
export const memoryStates:Record<string,string> = {
  active:'Активна', proposed:'На проверке', disputed:'Спорная', stale:'Устарела', superseded:'Заменена', archived:'В архиве',
}
export const labels:Record<string,string> = {
  ...taskStates, ...memoryStates, session:'Сессия', task:'Задача', memory:'Память', project:'Проект',
  global:'Глобальная', domain:'Домен', agent:'Агент', draft:'Черновик', ready:'Готов', paused:'На паузе',
  achieved:'Достигнута', abandoned:'Отменена', inactive:'Неактивен', deprecated:'Устарел',
  ok:'В норме', warn:'Внимание', error:'Ошибка', user:'Пользователь', assistant:'Ассистент', tool:'Инструмент',
  system:'Система', pending:'В очереди', running:'Выполняется', failed:'Ошибка', dead:'Остановлено',
  code:'Код', docs:'Документация', 'non-code':'Другое',
}
export const types:Record<string,string> = {
  fact:'Факт', decision:'Решение', rule:'Правило', preference:'Предпочтение', feedback:'Обратная связь',
  lesson:'Урок', negative:'Ограничение', reference:'Справка', state:'Состояние',
}
export const memoryTypeGroups = [
  {label:'Основные', values:['fact','decision','rule','preference']},
  {label:'Дополнительные', values:['feedback','lesson','negative','reference','state']},
] as const
export const memoryTypeHelp:Record<string,string> = {
  fact:'Устойчивое обстоятельство, зафиксированное как факт.',
  decision:'Уже принятый выбор.',
  rule:'Обязательное правило работы.',
  preference:'Желаемый, но не обязательный вариант.',
  feedback:'Отзыв или корректировка работы.',
  lesson:'Вывод из полученного опыта.',
  negative:'Ограничение или неудачный подход.',
  reference:'Справочная информация или источник.',
  state:'Текущее, обычно временное состояние.',
}
export const num = (n:number) => n.toLocaleString('ru-RU')
export function date(t?:number, time = true) {
  return t ? new Date(t).toLocaleString('ru-RU',{dateStyle:'short', timeStyle:time?'short':undefined}) : '—'
}
export function matches(query:string, ...values:unknown[]) {
  return values.join(' ').toLowerCase().includes(query.trim().toLowerCase())
}
export function download(name:string, rows:unknown[][]) {
  const csv = rows.map(row => row.map(item => {
    const value = String(item ?? '').replaceAll('"','""')
    return '"' + (/^[\s]*[=+@-]/.test(value) ? "'" : '') + value + '"'
  }).join(';')).join('\r\n')
  const url = URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}))
  const a = document.createElement('a')
  a.href = url
  a.download = 'aks-' + name + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url),2000)
}
export const theme = ref(localStorage.getItem('aks-theme') || 'light')
export const perPage = ref(Number(localStorage.getItem('aks-per-page')) || 20)
watch([theme,perPage], () => {
  localStorage.setItem('aks-theme',theme.value)
  localStorage.setItem('aks-per-page',String(perPage.value))
  document.documentElement.dataset.theme = theme.value
  document.querySelector('meta[name=theme-color]')?.setAttribute('content',theme.value==='dark'?'#161c20':'#f6f8f9')
}, { immediate:true })

export function selectedFilter(key:string, event:Event) {
  return filter({[key]:(event.target as HTMLSelectElement).value || undefined})
}
export const offset = computed(() => Math.max(0,(Number(field('page')) || 1)-1)*perPage.value)
export function slice<T>(items:T[]) { return items.slice(offset.value,offset.value+perPage.value) }
