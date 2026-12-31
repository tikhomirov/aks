<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, ChevronUp, Download, Goal, ListTree, Search, SlidersVertical } from 'lucide-vue-next'
import { api, date, download, field, filter, labels, matches, num, perPage, projectName, resource } from '../shared'
import Pager from '../components/Pager.vue'
import State from '../components/State.vue'
import Status from '../components/Status.vue'

interface Entry {
  id: number; project_id: string; title: string; status: string; created_at: number; updated_at: number
}
interface Strategy extends Entry {
  vision: string | null; owner: string | null; horizon: string | null; value_proposition: string | null
  differentiation: string | null; goals: string[]; metrics: string[]; guardrails: string[]
}
interface Plan extends Entry {
  strategy_id: number | null; goal: string; scope: string | null; assumptions: string | null
  risks: string | null; rollback_plan: string | null
}

const props = defineProps<{ project: string }>()
const { data, error, loading, reload } = resource(signal =>
  api<{strategies: Strategy[]; plans: Plan[]}>('strategy', {project:props.project}, undefined, signal))
const strategies = computed(() => data.value?.strategies || [])
const plans = computed(() => data.value?.plans || [])
const parents = computed(() => new Map(strategies.value.map(s => [s.id,s.title])))
const planCounts = computed(() => {
  const counts = new Map<number, number>()
  for (const p of plans.value) if (p.strategy_id) counts.set(p.strategy_id, (counts.get(p.strategy_id) || 0) + 1)
  return counts
})
const showPlans = computed(() => field('view', !strategies.value.length && plans.value.length ? 'plans' : 'strategies') === 'plans')
const items = computed<(Strategy|Plan)[]>(() => showPlans.value ? plans.value : strategies.value)
const statuses = computed(() => new Set(items.value.map(item => item.status)))
const planLabels: Record<string,string> = { blocked:'Заблокирован', cancelled:'Отменён', done:'Выполнен' }
const status = (id: string) => (showPlans.value && planLabels[id]) || labels[id] || id
const parent = (p: Plan) => p.strategy_id ? parents.value.get(p.strategy_id) || '#' + p.strategy_id : 'Без стратегии'
const rows = computed(() => items.value.filter(item => {
  if (field('status') && item.status !== field('status')) return false
  if ('goal' in item && field('strategy') && String(item.strategy_id ?? 'none') !== field('strategy')) return false
  const extra = 'goal' in item
    ? [item.goal, parent(item), item.scope, item.risks]
    : [item.vision, item.owner, item.goals, item.metrics, item.guardrails]
  return matches(field('q'), item.title, projectName(item.project_id), ...extra)
}))
const start = computed(() => Math.max(0, (Number.parseInt(field('page','1')) || 1) - 1) * perPage.value)
function reset(view = showPlans.value ? 'plans' : 'strategies', strategy?: number) {
  filter({view, strategy, q:undefined, status:undefined, expanded:undefined})
}
function change(key: string, event: Event) {
  filter({[key]:(event.target as HTMLInputElement).value || undefined, expanded:undefined})
}
function exportRows() {
  const columns = showPlans.value ? ['Стратегия','Цель','Риски'] : ['Ответственный','Цели','Метрики']
  download(showPlans.value ? 'plans' : 'strategies', [
    ['ID','Название','Проект','Статус','Обновлено',...columns],
    ...rows.value.map(item => [item.id,item.title,projectName(item.project_id),status(item.status),date(item.updated_at),
      ...('goal' in item ? [parent(item),item.goal,item.risks] : [item.owner,item.goals.join('\n'),item.metrics.join('\n')])]),
  ])
}
</script>

<template>
  <State :loading="loading" :error="error" @retry="reload">
    <div class="stack">
      <section class="panel">
        <div class="panel-head">
          <h2><span class="tile"><SlidersVertical/></span>Фильтры</h2>
          <button class="text-link" @click="reset()">Сбросить все</button>
        </div>
        <div class="filters">
          <label class="query">
            <Search/>
            <input name="q" type="search" aria-label="Поиск по названию или цели" placeholder="Название или цель…" :value="field('q')" @input="change('q',$event)">
          </label>
          <select name="status" aria-label="Статус" :value="field('status')" @change="change('status',$event)">
            <option value="">Все статусы</option>
            <option v-for="id in statuses" :key="id" :value="id">{{ status(id) }}</option>
          </select>
          <select v-if="showPlans" class="parent" name="strategy" aria-label="Стратегия плана" :value="field('strategy')" @change="change('strategy',$event)">
            <option value="">Все стратегии</option>
            <option value="none">Без стратегии</option>
            <option v-for="s in strategies" :key="s.id" :value="s.id">#{{ s.id }} · {{ s.title }}</option>
          </select>
        </div>
      </section>
      <section class="panel">
        <div class="panel-head">
          <h2><span class="tile"><ListTree v-if="showPlans"/><Goal v-else/></span>{{ showPlans ? 'Планы' : 'Стратегии' }}</h2>
          <small class="muted" aria-live="polite">{{ num(rows.length) }} из {{ num(items.length) }}</small>
          <button class="icon actions" aria-label="Скачать список в CSV" title="Скачать CSV" :disabled="!rows.length" @click="exportRows"><Download/></button>
          <div class="segments" role="group" aria-label="Вид записей">
            <button :aria-pressed="!showPlans" @click="reset('strategies')">Стратегии</button>
            <button :aria-pressed="showPlans" @click="reset('plans')">Планы</button>
          </div>
        </div>
        <State :empty="!items.length ? (showPlans ? 'Планов пока нет' : 'Стратегий пока нет') : !rows.length ? 'Ничего не найдено' : ''">
          <template #action><button v-if="items.length" class="btn" @click="reset()">Сбросить фильтры</button></template>
          <table class="responsive" :aria-label="showPlans ? 'Планы' : 'Стратегии'">
            <thead>
              <tr><th>Название</th><th style="width:17%">Проект</th><th style="width:19%">{{ showPlans ? 'Стратегия' : 'Ответственный' }}</th>
                <th style="width:158px">Статус</th><th style="width:112px">Обновлено</th><th style="width:42px"></th></tr>
            </thead>
            <tbody>
              <template v-for="item in rows.slice(start,start+perPage)" :key="item.id">
                <tr>
                  <td><button class="row-link" :aria-expanded="field('expanded') === String(item.id)"
                    @click="filter({expanded:field('expanded') === String(item.id) ? undefined : item.id, page:field('page') || undefined})">
                    <span class="muted">#{{ item.id }}</span> {{ item.title }}
                  </button></td>
                  <td>{{ projectName(item.project_id) }}</td>
                  <td>{{ 'goal' in item ? parent(item) : item.owner || '—' }}</td>
                  <td><Status :value="item.status" :label="status(item.status)"/></td>
                  <td>{{ date(item.updated_at,false) }}</td>
                  <td class="end"><ChevronUp v-if="field('expanded') === String(item.id)"/><ChevronDown v-else/></td>
                </tr>
                <tr v-if="field('expanded') === String(item.id)">
                  <td colspan="6">
                    <dl class="pre">
                      <template v-if="'goal' in item">
                        <div><dt>Цель</dt><dd>{{ item.goal }}</dd></div>
                        <div v-if="item.scope"><dt>Объём работ</dt><dd>{{ item.scope }}</dd></div>
                        <div v-if="item.assumptions"><dt>Допущения</dt><dd>{{ item.assumptions }}</dd></div>
                        <div v-if="item.risks"><dt>Риски</dt><dd>{{ item.risks }}</dd></div>
                        <div v-if="item.rollback_plan"><dt>План отката</dt><dd>{{ item.rollback_plan }}</dd></div>
                      </template>
                      <template v-else>
                        <div v-if="item.vision"><dt>Видение</dt><dd>{{ item.vision }}</dd></div>
                        <div v-if="item.value_proposition"><dt>Ценность</dt><dd>{{ item.value_proposition }}</dd></div>
                        <div v-if="item.differentiation"><dt>Отличия</dt><dd>{{ item.differentiation }}</dd></div>
                        <div v-if="item.horizon"><dt>Горизонт</dt><dd>{{ item.horizon }}</dd></div>
                        <div v-if="item.goals.length"><dt>Цели</dt><dd>{{ item.goals.join('\n') }}</dd></div>
                        <div v-if="item.metrics.length"><dt>Метрики</dt><dd>{{ item.metrics.join('\n') }}</dd></div>
                        <div v-if="item.guardrails.length"><dt>Ограничения</dt><dd>{{ item.guardrails.join('\n') }}</dd></div>
                        <div><dt>Связанные планы</dt><dd>
                          <button v-if="planCounts.has(item.id)" class="text-link" @click="reset('plans', item.id)">Показать все ({{ planCounts.get(item.id) }})</button>
                          <span v-else>Пока нет</span>
                        </dd></div>
                      </template>
                      <div><dt>Дата создания</dt><dd>{{ date(item.created_at) }}</dd></div>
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

<style scoped>
.filters .parent { max-width:min(100%, 340px); }
</style>
