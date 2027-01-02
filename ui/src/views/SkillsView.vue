<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, ChevronUp, Copy, Download, Layers, Search, SlidersVertical } from 'lucide-vue-next'
import { api, date, download, field, filter, labels, matches, notify, num, perPage, resource } from '../shared'
import Pager from '../components/Pager.vue'
import State from '../components/State.vue'
import Status from '../components/Status.vue'

interface Skill {
  id: number; name: string; description: string | null; category: string | null; status: string
  path: string; origin: string; scope: string; updated_at: number; created_at: number
  project_name?: string; project_code?: string; version?: string | null; last_used?: number | null; usage_count?: number | null
}

const props = defineProps<{ project: string }>()
const { data, error, loading, reload } = resource(signal =>
  api<{items: Skill[]; categories?: Record<string, string>}>('skills', {project:props.project}, undefined, signal))
const items = computed(() => data.value?.items || [])
const origins: Record<string, string> = { system:'Система', user:'Пользователь', external:'Внешний', agent:'Агент' }
const skillId = (s: Skill) => ('project_name' in s ? 'local-' : 'global-') + s.id
const category = (id: string) => data.value?.categories?.[id] || (id === 'other' ? 'Разное' : id)
const source = (s: Skill) => s.project_code || s.project_name || (s.scope === 'global' ? 'Глобальный' : labels[s.scope] || s.scope)
const state = (id: string) => id === 'active' ? 'Активен' : labels[id] || id
const options = {
  category: { label:'Все категории', title:category, get:(s: Skill) => s.category || 'other' },
  scope: { label:'Все области', title:(id: string) => id === 'project' ? 'Проектные' : id === 'global' ? 'Глобальные' : labels[id] || id, get:(s: Skill) => s.scope },
  origin: { label:'Все источники', title:(id: string) => origins[id] || id, get:(s: Skill) => s.origin },
  status: { label:'Все статусы', title:state, get:(s: Skill) => s.status },
}
const filters = computed(() => Object.entries(options).map(([key, spec]) => ({
  key, ...spec, choices: [...new Set(items.value.map(spec.get))].sort((a,b) => spec.title(a).localeCompare(spec.title(b),'ru')),
})))
const rows = computed(() => items.value.filter(s =>
  filters.value.every(f => !field(f.key) || field(f.key) === f.get(s)) &&
  matches(field('q'), s.name, s.description, s.category, category(s.category || 'other'), s.project_code, s.project_name, s.path)))
const start = computed(() => Math.max(0, (Number.parseInt(field('page','1')) || 1) - 1) * perPage.value)
function change(key: string, event: Event) {
  filter({[key]:(event.target as HTMLInputElement).value || undefined, expanded:undefined})
}
function reset() {
  filter({q:undefined,category:undefined,scope:undefined,origin:undefined,status:undefined,expanded:undefined})
}
function exportSkills() {
  download('skills', [
    ['Навык','Категория','Область','Источник','Статус','Обновлён','Описание'],
    ...rows.value.map(s => [s.name,category(s.category || 'other'),source(s),origins[s.origin] || s.origin,state(s.status),date(s.updated_at),s.description]),
  ])
}
async function copyPath(path: string) {
  try {
    await navigator.clipboard.writeText(path)
    notify('Путь скопирован')
  } catch {
    notify('Нет доступа к буферу обмена. Выделите путь и скопируйте вручную.')
  }
}
</script>

<template>
  <State :loading="loading" :error="error" @retry="reload">
    <div class="stack">
      <section class="panel">
        <div class="panel-head">
          <h2><span class="tile"><SlidersVertical/></span>Фильтры</h2>
          <button class="text-link" @click="reset">Сбросить все</button>
        </div>
        <div class="filters">
          <label class="query">
            <Search/>
            <input name="q" type="search" aria-label="Поиск навыков" placeholder="Название или описание…" :value="field('q')" @input="change('q',$event)">
          </label>
          <select v-for="f in filters" :key="f.key" :name="f.key" :aria-label="f.label" :value="field(f.key)" @change="change(f.key,$event)">
            <option value="">{{ f.label }}</option>
            <option v-for="choice in f.choices" :key="choice" :value="choice">{{ f.title(choice) }}</option>
          </select>
        </div>
      </section>
      <section class="panel">
        <div class="panel-head">
          <h2><span class="tile"><Layers/></span>Каталог навыков</h2>
          <small class="muted" aria-live="polite">{{ num(rows.length) }} из {{ num(items.length) }}</small>
          <button class="icon actions" aria-label="Скачать навыки в CSV" title="Скачать CSV" :disabled="!rows.length" @click="exportSkills"><Download/></button>
        </div>
        <State :empty="!items.length ? 'Навыки ещё не добавлены' : !rows.length ? 'Подходящих навыков нет' : ''">
          <template #action><button v-if="items.length" class="btn" @click="reset">Сбросить фильтры</button></template>
          <table class="responsive" aria-label="Навыки">
            <thead><tr><th>Название</th><th style="width:20%">Категория</th><th style="width:16%">Область</th>
              <th style="width:16%">Источник</th><th style="width:145px">Статус</th><th style="width:42px"></th></tr></thead>
            <tbody>
              <template v-for="s in rows.slice(start,start+perPage)" :key="skillId(s)">
                <tr>
                  <td><button class="row-link" :aria-expanded="field('expanded') === skillId(s)"
                    @click="filter({expanded:field('expanded') === skillId(s) ? undefined : skillId(s), page:field('page') || undefined})">
                    <span translate="no">{{ s.name }}</span>
                  </button></td>
                  <td>{{ category(s.category || 'other') }}</td>
                  <td>{{ source(s) }}</td>
                  <td>{{ origins[s.origin] || s.origin }}</td>
                  <td><Status :value="s.status" :label="state(s.status)"/></td>
                  <td class="end"><ChevronUp v-if="field('expanded') === skillId(s)"/><ChevronDown v-else/></td>
                </tr>
                <tr v-if="field('expanded') === skillId(s)">
                  <td colspan="6">
                    <dl>
                      <div><dt>Описание</dt><dd class="pre">{{ s.description || 'Описание не задано' }}</dd></div>
                      <div v-if="s.project_name"><dt>Проект</dt><dd>{{ s.project_name }}</dd></div>
                      <div v-if="s.path"><dt>Файл</dt><dd class="line"><code>{{ s.path }}</code>
                        <button class="icon" aria-label="Скопировать путь" title="Скопировать путь" @click="copyPath(s.path)"><Copy/></button></dd></div>
                      <div><dt>Версия</dt><dd>{{ s.version || 'Нет данных' }}</dd></div>
                      <div><dt>Использований</dt><dd>{{ s.usage_count == null ? 'Нет данных' : num(s.usage_count) }}<span v-if="s.usage_count != null && s.last_used"> · Последнее {{ date(s.last_used) }}</span></dd></div>
                      <div><dt>Обновлён</dt><dd>{{ date(s.updated_at) }}</dd></div>
                    </dl>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
          <Pager :total="rows.length"/>
        </State>
      </section>
    </div>
  </State>
</template>
