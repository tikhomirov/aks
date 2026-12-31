<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, Bot, ChevronLeft, ChevronRight, CircleCheckBig, Database, FolderClosed,
  Goal, Layers, ListChecks, ListTree, RotateCw, Search, Waypoints } from 'lucide-vue-next'
import { api, date, detail, field, filter, labels, link, matches, num, resource, route, router } from '../shared'
import State from '../components/State.vue'

const kinds = {
  project: { title: 'Проект', icon: FolderClosed },
  memory: { title: 'Запись памяти', icon: Database },
  task: { title: 'Задача', icon: ListChecks },
  decision: { title: 'Решение', icon: CircleCheckBig },
  skill: { title: 'Навык', icon: Layers },
  strategy: { title: 'Стратегия', icon: Goal },
  plan: { title: 'План', icon: ListTree },
  cycle: { title: 'Цикл', icon: RotateCw },
  agent: { title: 'Агент', icon: Bot },
}
const relations: Record<string, string> = {
  contains: 'Состав проекта', task_memory: 'Память задачи', related: 'Связь',
  supersedes: 'Замена', conflicts: 'Конфликт', handoff: 'Передача', claims: 'Исполнитель',
  drift: 'Расхождение', assigned: 'Назначение', plans: 'Планирование', iterates: 'Итерация',
}
interface GraphNode {
  id: string; kind: keyof typeof kinds; label: string; status: string; updated_at: number | null
}
interface Graph {
  nodes: GraphNode[]
  edges: { source: string; target: string; relation: string }[]
  truncated: boolean
}

const props = defineProps<{ project: string }>()
const { data, error, loading, reload } = resource(signal =>
  api<Graph>('graph', { project: props.project }, undefined, signal))
const byId = computed(() => new Map(data.value?.nodes.map(n => [n.id, n])))
const links = computed(() => {
  const adjacency = new Map<string, Map<string, string>>()
  for (const id of byId.value.keys()) adjacency.set(id, new Map())
  for (const { source, target, relation } of data.value?.edges ?? []) {
    const name = relations[relation] || relation
    adjacency.get(source)?.set(target, name)
    adjacency.get(target)?.set(source, name)
  }
  return adjacency
})
const degree = (id: string) => links.value.get(id)?.size || 0
const ranked = computed(() => [...byId.value.values()].sort((a, b) =>
  degree(b.id) - degree(a.id) || (b.updated_at || 0) - (a.updated_at || 0)))
const focus = computed(() => byId.value.get(field('node')) || ranked.value[0])
const target = computed(() => {
  const { kind, id } = focus.value
  if (kind === 'decision' || kind === 'memory') return detail('memory', id.slice(2))
  if (kind === 'task' || kind === 'project') return detail(kind, id.slice(id.indexOf(':') + 1))
})

const visibleTypes = computed(() => new Set(ranked.value.map(n => n.kind)))
const results = computed(() => ranked.value.filter(n =>
  (!field('kind') || field('kind') === n.kind) && matches(field('q'), n.id, n.label)))
const neighbours = computed(() => {
  const nearby = links.value.get(focus.value?.id)
  return ranked.value.filter(n => nearby?.has(n.id))
})
function page(key: string, count: number, size: number) {
  const total = Math.max(1, Math.ceil(count / size))
  const current = Math.min(total, Math.max(1, Number.parseInt(field(key)) || 1))
  return { current, total, start: size * (current - 1) }
}
const list = computed(() => page('results', results.value.length, 7))
const ring = computed(() => page('connections', neighbours.value.length, 6))
const points = computed(() => {
  const group = neighbours.value.slice(ring.value.start, ring.value.start + 6)
  return group.map((node, i) => {
    const angle = 2 * Math.PI * i / group.length
    const relation = links.value.get(focus.value.id)?.get(node.id)
    return { node, relation, x: 50 + 36 * Math.sin(angle), y: 50 - 36 * Math.cos(angle) }
  })
})
function select(id: string) {
  router.push({ query: { ...route.value.query, node: id, connections: undefined } })
}
</script>

<template>
  <State v-if="error || loading" :error="error" :loading="loading" @retry="reload" />
  <div v-else-if="!focus" class="panel">
    <h2><span class="tile"><Waypoints /></span>Пока нет объектов</h2>
    <p class="muted">Создайте задачу или запись памяти, чтобы увидеть её связи с проектом.</p>
    <RouterLink class="btn primary" :to="link('create')">Создать</RouterLink>
  </div>
  <div v-else class="graph">
    <section class="panel map">
      <div class="line heading">
        <h2><span class="tile"><Waypoints /></span>Карта связей</h2>
        <span class="muted">Связей у объекта · {{ num(neighbours.length) }}</span>
      </div>
      <div class="canvas">
        <svg class="edges" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <line v-for="p in points" :key="p.node.id" x1="50" y1="50" :x2="p.x" :y2="p.y"
            vector-effect="non-scaling-stroke" />
        </svg>
        <div class="node root" aria-live="polite">
          <span class="mark"><component :is="kinds[focus.kind].icon" /></span>
          <strong>{{ focus.label }}</strong>
        </div>
        <button v-for="{ node, relation, x, y } in points" :key="node.id" class="node"
          :style="{left: x + '%', top: y + '%'}" :title="relation + ' · ' + node.label"
          :aria-label="kinds[node.kind].title + ' · ' + node.label + ' · ' + relation"
          @click="select(node.id)">
          <span class="mark" :data-kind="node.kind"><component :is="kinds[node.kind].icon" /></span>
          <strong>{{ node.label }}</strong>
          <small>{{ relation }}</small>
        </button>
        <small v-if="!neighbours.length" class="isolated muted">Нет связей с другими объектами</small>
      </div>
      <div v-if="ring.total > 1" class="line graph-pager">
        <button aria-label="Предыдущие связи" :disabled="ring.current === 1"
          @click="filter({connections:ring.current-1})"><ChevronLeft /></button>
        {{ ring.current }} / {{ ring.total }}
        <button aria-label="Следующие связи" :disabled="ring.current === ring.total"
          @click="filter({connections:ring.current+1})"><ChevronRight /></button>
      </div>
      <div class="line heading">
        <div class="info">
          <small class="muted">{{ kinds[focus.kind].title }} · {{ focus.status==='active' && ['project','skill','plan','agent','cycle'].includes(focus.kind) ? 'Активен' : labels[focus.status] || focus.status }}<template v-if="focus.updated_at"> · {{ date(focus.updated_at, false) }}</template></small>
          <h3>{{ focus.label }}</h3>
        </div>
        <RouterLink v-if="target" class="btn" :to="target">Открыть <ArrowUpRight /></RouterLink>
      </div>
    </section>
    <section class="panel directory">
      <div class="line heading">
        <h2><span class="tile"><ListTree /></span>Объекты</h2>
        <span class="muted" aria-live="polite">{{ num(results.length) }} из {{ num(ranked.length) }}</span>
      </div>
      <label class="find">
        <Search aria-hidden="true" />
        <input type="search" name="q" aria-label="Поиск по графу" placeholder="Название или ID…" :value="field('q')"
          @input="filter({q:($event.target as HTMLInputElement).value || undefined,results:undefined})" />
      </label>
      <select aria-label="Тип объекта" :value="field('kind')"
        @change="filter({kind:($event.target as HTMLSelectElement).value || undefined,results:undefined})">
        <option value="">Все типы</option>
        <option v-for="kind in visibleTypes" :key="kind" :value="kind">{{ kinds[kind].title }}</option>
      </select>
      <small v-if="data?.truncated" class="muted">Показана часть графа. Выберите проект, чтобы сузить выборку.</small>
      <div v-if="results.length">
        <button v-for="row in results.slice(list.start, list.start + 7)" :key="row.id" class="entry"
          :aria-pressed="row.id === focus.id" :title="row.label" @click="select(row.id)">
          <span class="mark" :data-kind="row.kind"><component :is="kinds[row.kind].icon" /></span>
          <span>{{ row.label }}</span>
          <small class="muted" :aria-label="'Связей ' + degree(row.id)">{{ num(degree(row.id)) }}</small>
        </button>
      </div>
      <div v-else>
        <p>Совпадений нет</p>
        <button class="btn" @click="filter({q:undefined,kind:undefined,results:undefined})">Сбросить фильтры</button>
      </div>
      <div v-if="list.total > 1" class="line graph-pager">
        <button aria-label="Предыдущие объекты" :disabled="list.current === 1"
          @click="filter({results:list.current-1})"><ChevronLeft /></button>
        {{ list.current }} / {{ list.total }}
        <button aria-label="Следующие объекты" :disabled="list.current === list.total"
          @click="filter({results:list.current+1})"><ChevronRight /></button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.graph { display:grid; grid-template-columns:minmax(0, 1fr) clamp(315px, 30%, 425px); gap:22px; }
.map,.directory { min-width:0; display:flex; flex-direction:column; gap:16px; }
.heading { justify-content:space-between; flex-wrap:wrap; }
.heading .muted,.graph-pager { font-size:14px; }
.info { min-width:0; flex:1 1 190px; overflow-wrap:anywhere; }
.info h3 { margin:5px 0 0; font-size:18px; }
.canvas {
  position:relative; min-height:420px; flex:1; border-radius:10px; isolation:isolate;
  background:radial-gradient(var(--line) 1px, transparent 1px) 0 0 / 17px 17px var(--bg);
}
.edges { width:100%; height:100%; position:absolute; inset:0; stroke:#9bafb4; stroke-width:1.6; }
.node {
  position:absolute; translate:-50% -50%; top:50%; left:50%; display:grid; justify-items:center;
  gap:4px; width:30%; max-width:164px; color:var(--ink); background:var(--surface);
  border:1px solid var(--border); border-radius:10px; text-align:center; padding:9px 5px;
}
.node strong { max-width:100%; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical;
  overflow:hidden; overflow-wrap:anywhere; font-size:14px; font-weight:550; line-height:1.28; }
.node small { max-width:100%; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; color:var(--muted); font-size:11px; }
.node:hover,.node:focus-visible { z-index:1; border-color:var(--ink); }
.root { background:#091326; border-color:#091326; color:white; padding-block:15px; }
.mark { display:grid; place-items:center; width:30px; height:30px; border-radius:7px; color:#152524; background:#b9dfa4; }
.mark svg,.graph-pager svg,.find svg { width:18px; height:18px; }
.mark[data-kind=memory],.mark[data-kind=decision] { background:#afe3e0; }
.mark[data-kind=task] { background:#bdcbee; }
.mark[data-kind=skill],.mark[data-kind=agent] { background:#ecd0ed; }
.isolated { position:absolute; top:70%; width:100%; text-align:center; }
.find { position:relative; }
.find svg { position:absolute; left:12px; top:50%; translate:0 -50%; }
.find input,.directory select { width:100%; border:1px solid var(--border); border-radius:8px; padding:0 12px; min-height:44px; }
.find input { padding-left:38px; }
.entry { width:100%; display:grid; grid-template-columns:auto 1fr auto; text-align:left; gap:10px;
  align-items:center; min-height:54px; padding-inline:8px; border-bottom:1px solid var(--line); font-size:14px; }
.entry span:nth-child(2) { white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
.entry:hover,.entry[aria-pressed=true] { border-radius:8px; background:var(--bg); }
.entry[aria-pressed=true] { box-shadow:inset 3px 0 #92c377; }
.graph-pager { justify-content:center; }
.graph-pager button { display:grid; place-items:center; width:36px; height:36px; border:1px solid var(--border); border-radius:8px; }
.graph-pager button:disabled { opacity:.45; }
@media (max-width:1130px) {
  .graph { grid-template-columns:minmax(0, 1fr); }
}
@media (max-width:600px) {
  .canvas { min-height:380px; }
  .node strong { font-size:12px; }
  .graph-pager button { width:44px; height:44px; }
}
</style>
