<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ArrowRight, Blocks, Check, CircleAlert, LoaderCircle, Monitor, Moon, RotateCcw, SlidersHorizontal, Sun, X } from 'lucide-vue-next'
import State from '../components/State.vue'
import { api, filter, message, notify, perPage, project, projectKey, projects, refresh, resource, selected, theme } from '../shared'

defineOptions({ inheritAttrs: false })
interface ModuleInfo {
  name: string; description: string; source: 'legacy' | 'global' | 'project'
  enabled: boolean; active: boolean; dependencies: string[]; blockedBy: string[]
}
interface Snapshot { profile: string; modules: Record<string, ModuleInfo>; tools: string[] }
interface Settings extends Snapshot { profiles: string[]; scope: 'global' | 'project'; project: string | null }
interface Change { project: string; action: 'profile' | 'enable' | 'disable' | 'reset'; value?: string }
interface Plan { before: Snapshot; after: Snapshot; changed: string[]; warning?: string }

const { data, error, loading, reload } = resource(signal =>
  api<Settings>('modules', { project: project.value }, undefined, signal))
const profile = ref('')
const status = ref('')
const statuses = { active: 'Включён', paused: 'Приостановлен', inactive: 'Выключен' }
const sources = { legacy: 'По умолчанию', global: 'Общие настройки', project: 'Проект' }
const state = (mod: ModuleInfo): keyof typeof statuses => mod.active ? 'active' : mod.enabled ? 'paused' : 'inactive'
const names = (ids: string[]) => ids.map(id => data.value?.modules[id]?.name || id).join(', ')
const entries = computed(() => Object.entries(data.value?.modules ?? {}))
const rows = computed(() => entries.value.filter(([, mod]) => !status.value || state(mod) === status.value))
const active = computed(() => entries.value.filter(([, mod]) => mod.active).length)
const scopeName = computed(() => project.value === 'all' ? 'Общие настройки' : 'Проект «' + (selected.value?.name || project.value) + '»')
const local = computed(() => entries.value.some(([, mod]) => mod.source === data.value?.scope))

const dialog = ref<HTMLDialogElement>()
const change = shallowRef<Change>()
const plan = shallowRef<Plan>()
const failure = ref('')
const saving = ref(false)
const title = computed(() => {
  const action = change.value
  if (!action) return ''
  if (action.action === 'profile') return 'Профиль ' + action.value
  if (!action.value) return 'Сброс настроек модулей'
  const verb = { enable: 'Включить', disable: 'Выключить', reset: 'Сбросить настройки' }[action.action]
  return verb + ' «' + names([action.value]) + '»'
})
const canApply = computed(() => plan.value && (plan.value.changed.length > 0 ||
  plan.value.before.profile !== plan.value.after.profile || !!plan.value.warning))
let request: AbortController | undefined
onBeforeUnmount(() => request?.abort())

function close() {
  if (saving.value) return
  request?.abort()
  dialog.value?.close()
}
function retryPreview() {
  if (change.value) preview(change.value.action, change.value.value)
}
async function preview(action: Change['action'], value?: string) {
  if (saving.value || !data.value) return
  request?.abort()
  request = new AbortController()
  const { signal } = request
  change.value = { action, value, project: data.value.project ?? 'all' }
  failure.value = ''
  plan.value = undefined
  if (!dialog.value?.open) dialog.value?.showModal()
  try {
    const result = await api<Plan>('modules', {}, { ...change.value, preview: true }, signal)
    if (!signal.aborted) plan.value = result
  } catch (e) {
    if (!signal.aborted) failure.value = message(e)
  }
}
async function apply() {
  if (saving.value || !change.value || !canApply.value) return
  saving.value = true
  failure.value = ''
  try {
    await api('modules', {}, { ...change.value, preview: false })
    profile.value = ''
    dialog.value?.close()
    notify('Настройки модулей сохранены')
  } catch (e) {
    failure.value = message(e)
    plan.value = undefined
  } finally {
    saving.value = false
    refresh()
  }
}
</script>

<template>
  <div class="stack settings">
    <div class="split">
      <section class="panel">
        <div class="panel-head">
          <h2><span class="tile"><Monitor /></span>Интерфейс</h2>
          <small class="muted">В этом браузере</small>
        </div>
        <div class="setting">
          <span>Тема</span>
          <div class="segments" role="group" aria-label="Тема">
            <button :aria-pressed="theme === 'light'" @click="theme = 'light'"><Sun /> Светлая</button>
            <button :aria-pressed="theme === 'dark'" @click="theme = 'dark'"><Moon /> Тёмная</button>
          </div>
        </div>
        <label class="setting">
          Строк на странице
          <select v-model.number="perPage" name="perPage">
            <option v-for="size in [10, 20, 50]" :key="size" :value="size">{{ size }}</option>
          </select>
        </label>
      </section>
      <section class="panel">
        <div class="panel-head">
          <h2><span class="tile"><SlidersHorizontal /></span>Профиль AKS</h2>
          <button v-if="local" class="text-link line" :disabled="loading || !!error" @click="preview('reset')">
            <RotateCcw /> Сбросить
          </button>
        </div>
        <label class="setting">
          Область действия
          <select name="scope" :value="selected ? projectKey(selected) : 'all'"
            @change="filter({project: ($event.target as HTMLSelectElement).value})">
            <option value="all">Общие настройки</option>
            <option v-for="p in projects" :key="p.id" :value="projectKey(p)">{{ p.code ? p.code + ' · ' : '' }}{{ p.name }}</option>
          </select>
        </label>
        <div class="setting">
          <label for="profile">Профиль <strong>{{ data?.profile }}</strong></label>
          <div class="line">
            <select id="profile" v-model="profile" name="profile" :disabled="loading || !!error">
              <option value="">Выбрать</option>
              <option v-for="name in data?.profiles" :key="name" :value="name">{{ name }}</option>
            </select>
            <button class="btn compact" :disabled="!profile || loading || !!error" @click="preview('profile', profile)">Сравнить</button>
          </div>
        </div>
      </section>
    </div>

    <State :loading="loading && !data" :error="error" @retry="reload">
      <section v-if="data" class="panel" :aria-busy="loading">
        <div class="panel-head">
          <div class="line wrap">
            <h2><span class="tile"><Blocks /></span>Модули</h2>
            <span class="muted small">Активны {{ active }} из {{ entries.length }} · Инструменты MCP {{ data.tools.length }}</span>
          </div>
          <div class="filters">
            <select v-model="status" aria-label="Статус модуля" name="status">
              <option value="">Все статусы</option>
              <option v-for="(label, key) in statuses" :key="key" :value="key">{{ label }}</option>
            </select>
          </div>
        </div>
        <table v-if="rows.length" class="responsive">
          <thead>
            <tr><th>Модуль</th><th>Зависимости</th><th>Источник</th><th>Статус</th><th class="end">Действия</th></tr>
          </thead>
          <tbody>
            <tr v-for="[id, mod] in rows" :key="id">
              <td class="module">
                <strong>{{ mod.name }}</strong>
                <small class="muted">{{ mod.description }}</small>
              </td>
              <td class="small">
                <template v-if="mod.blockedBy.length">
                  <span class="error">{{ names(mod.blockedBy) }}</span>
                  <button class="text-link dependencies" :disabled="loading" @click="preview('enable', id)">Включить зависимости</button>
                </template>
                <span v-else-if="mod.dependencies.length"><span class="mobile-label">Зависит от модулей </span>{{ names(mod.dependencies) }}</span>
                <span v-else class="muted">Без зависимостей</span>
              </td>
              <td class="small muted">{{ sources[mod.source] }}</td>
              <td><span class="status" :data-status="state(mod)">{{ statuses[state(mod)] }}</span></td>
              <td class="end">
                <div class="line controls">
                  <button v-if="data.profile === 'Custom' && mod.source === data.scope" class="icon" :disabled="loading"
                    :aria-label="'Сбросить настройки модуля «' + mod.name + '»'" title="Сбросить настройки модуля"
                    @click="preview('reset', id)"><RotateCcw /></button>
                  <button class="btn compact" :disabled="loading" :aria-label="(mod.enabled ? 'Выключить' : 'Включить') + ' «' + mod.name + '»'"
                    @click="preview(mod.enabled ? 'disable' : 'enable', id)">{{ mod.enabled ? 'Выключить' : 'Включить' }}</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
        <State v-else empty="Нет модулей с таким статусом">
          <template #action><button class="btn compact" @click="status = ''">Все статусы</button></template>
        </State>
      </section>
    </State>

    <dialog ref="dialog" class="modal" aria-labelledby="change-title" @cancel.prevent="close">
      <header class="panel-head">
        <h2 id="change-title"><span class="tile"><SlidersHorizontal /></span>Проверьте изменения</h2>
        <button class="icon" aria-label="Закрыть" :disabled="saving" @click="close"><X /></button>
      </header>
      <small class="muted">{{ scopeName }}</small>
      <h3>{{ title }}</h3>
      <p v-if="failure" class="error notice" role="alert">{{ failure }}</p>
      <div v-else-if="plan" class="plan" aria-live="polite">
        <div class="notice spread">
          <span>{{ plan.before.profile }} <ArrowRight /> {{ plan.after.profile }}</span>
          <span>Инструменты MCP · {{ plan.before.tools.length }} <ArrowRight /> {{ plan.after.tools.length }}</span>
        </div>
        <p v-if="plan.warning" class="line warning"><CircleAlert />{{ plan.warning }}</p>
        <p v-if="!canApply" class="muted">Эти настройки уже действуют.</p>
        <div v-for="id in plan.changed" :key="id" class="spread delta">
          <strong>{{ plan.after.modules[id].name }}</strong>
          <div class="line">
            <span>{{ statuses[state(plan.before.modules[id])] }}<small>{{ sources[plan.before.modules[id].source] }}</small></span>
            <ArrowRight aria-label="Станет" />
            <span>{{ statuses[state(plan.after.modules[id])] }}<small>{{ sources[plan.after.modules[id].source] }}</small></span>
          </div>
        </div>
      </div>
      <div v-else class="state" role="status"><LoaderCircle class="spin" />Загрузка изменений…</div>
      <div class="line footer">
        <button class="btn" :disabled="saving" @click="close">Отмена</button>
        <button v-if="failure" class="btn primary" @click="retryPreview">Повторить просмотр</button>
        <button v-else class="btn primary" :disabled="!canApply || saving" @click="apply">
          <LoaderCircle v-if="saving" class="spin" /><Check v-else />Применить
        </button>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.setting { display:grid; grid-template-columns:minmax(0, 1fr) minmax(238px, 55%); gap:8px; align-items:center }
.setting + .setting { margin-top:14px }
.setting .line, .controls, .text-link { gap:6px }
.setting .btn { min-height:46px }
.settings .segments button { min-height:44px }
.segments svg, .text-link svg, .plan svg { width:17px; height:17px }
.mobile-label { display:none }
th:first-child { width:27% }
th:nth-child(3) { width:17% }
th:nth-child(4), th:last-child { width:165px }
.module small, .delta small { display:block; margin-top:3px; color:var(--muted) }
.dependencies { display:block; min-height:28px; text-align:left }
.controls, .footer { justify-content:flex-end }
.modal h3 { margin:5px 0 16px }
.plan { font-size:14px }
.notice, .warning { margin-bottom:12px }
.notice svg { margin-inline:4px }
.warning { background:color-mix(in srgb,#e9a629 16%,var(--surface)); border-radius:8px; padding:14px }
.delta { padding:10px 0 }
.delta + .delta { border-top:1px solid var(--line) }
.delta span { width:120px }
.footer { margin-top:18px; flex-wrap:wrap }
@media (min-width:761px) and (max-width:1220px), (max-width:500px) {
  .setting { grid-template-columns:minmax(0, 1fr) }
}
@media (max-width:900px) {
  th:first-child { width:22% }
  th:nth-child(3) { width:15% }
  th:nth-child(4) { width:152px }
}
@media (max-width:760px) {
  .responsive td.module { width:100%; color:var(--ink); font-size:15px }
  .mobile-label { display:inline }
  .text-link { min-height:44px }
  .responsive td:nth-child(4) { flex:1 1 36% }
  .responsive td:nth-child(2) { width:100% }
  .delta .line { width:100%; font-size:13px }
  .delta span { width:auto; flex:1; min-width:0 }
  .modal header h2 { flex:1 }
}
</style>
