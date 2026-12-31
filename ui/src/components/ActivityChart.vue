<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChartNoAxesColumn, ChartSpline, ChevronDown, Download } from 'lucide-vue-next'
import { download, field, filter, num, type Day } from '../shared'

const props = defineProps<{series:Day[]}>()
const lines = [
  { key:'sessions', name:'Сессии', color:'#81b26a', fill:'#b4de9f' },
  { key:'tasks', name:'Задачи', color:'#4baeb9', fill:'#9edede' },
  { key:'memories', name:'Память', color:'#8c99d5', fill:'#a0aee1' },
] as const
const hidden = ref<string[]>([])
const visible = computed(() => lines.filter(line => !hidden.value.includes(line.key)))
const columns = computed(() => field('chart') === 'bars')
const index = ref<number>()
watch(() => props.series, () => { index.value=undefined })
const last = computed(() => props.series.length - 1)
const step = computed(() => Math.max(1,Math.ceil(Math.max(...props.series.flatMap(d => visible.value.map(s => d[s.key])))/4)))
const x = (n:number) => (n + (columns.value ? .5 : 0)) / (last.value + (columns.value ? 1 : 0)) * 100
const y = (v:number) => 100 - v / step.value * 25
const tick = (date:string) => new Date(date+'T12:00:00').toLocaleDateString('ru-RU',{day:'numeric', month:'short'}).replace('.','')
const ticks = computed(() => Array.from({length:7},(_,i) => Math.round(i * last.value / 6)))
function curve(key:typeof lines[number]['key']) {
  return props.series.map((d,i) => {
    const end = x(i) * 6 + ',' + y(d[key]) * 2
    if (!i) return 'M' + end
    const mid = (x(i) + x(i-1)) * 3
    return 'C' + mid + ',' + y(props.series[i-1][key])*2 + ' ' + mid + ',' + y(d[key])*2 + ' ' + end
  }).join(' ')
}
function hover(event:PointerEvent) {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const fraction = (event.clientX - box.left)/box.width
  index.value = Math.max(0,Math.min(last.value,columns.value ? Math.floor(fraction*props.series.length) : Math.round(fraction*last.value)))
}
function keyboard(dir:number) {
  index.value = Math.max(0,Math.min(last.value,(index.value ?? last.value) + dir))
}
function toggle(key:string) {
  if (hidden.value.includes(key)) hidden.value = hidden.value.filter(k => k!==key)
  else if (visible.value.length>1) hidden.value.push(key)
  else hidden.value = []
}
function save() {
  download('activity',[['Дата',...lines.map(s=>s.name)],...props.series.map(d => [d.date,...lines.map(s=>d[s.key])])])
}
</script>
<template>
  <section class="panel activity">
    <div class="panel-head">
      <h2><span class="tile"><ChartNoAxesColumn/></span>Активность</h2>
      <label class="select-overlay">{{ series.length }} дней<ChevronDown/>
        <select aria-label="Период активности" :value="series.length" @change="filter({days:($event.target as HTMLSelectElement).value})">
          <option v-for="d in [7,14,30,90]" :key="d" :value="d">{{ d }} дней</option>
        </select>
      </label>
      <div class="actions">
        <button class="icon" title="Скачать CSV" aria-label="Скачать активность" @click="save"><Download/></button>
        <button class="icon" :title="columns?'Линии':'Столбцы'" :aria-label="columns?'Линии':'Столбцы'" @click="filter({chart:columns?undefined:'bars'})"><ChartSpline v-if="columns"/><ChartNoAxesColumn v-else/></button>
      </div>
    </div>
    <div class="plot" role="group" aria-label="Активность по дням. Стрелки вправо и влево переключают дни" tabindex="0"
      @focus="index=last" @blur="index=undefined" @keydown.left.prevent="keyboard(-1)" @keydown.right.prevent="keyboard(1)"
      @pointermove="hover" @pointerdown="hover" @pointerleave="index=undefined">
      <div v-for="i in 5" :key="i" class="gridline" :style="{bottom:(i-1)*25+'%'}"><span>{{ num((i-1)*step) }}</span></div>
      <svg viewBox="0 0 600 200" preserveAspectRatio="none" aria-hidden="true">
        <template v-for="(s,n) in visible" :key="s.key">
          <template v-if="columns">
            <rect v-for="(day,i) in series" :key="day.date" :width="430/series.length/visible.length"
              :x="x(i)*6 - 215/series.length + n*430/series.length/visible.length" :height="200-y(day[s.key])*2"
              :y="y(day[s.key])*2" :fill="s.fill" rx="1.5"/>
          </template>
          <template v-else>
            <linearGradient :id="s.key" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" :stop-color="s.fill" stop-opacity=".38"/><stop offset="100%" :stop-color="s.fill" stop-opacity=".045"/>
            </linearGradient>
            <path :d="curve(s.key)+' L600,200 L0,200 Z'" :fill="'url(#'+s.key+')'"/>
            <path :d="curve(s.key)" fill="none" :stroke="s.color" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linecap="round"/>
          </template>
        </template>
      </svg>
      <span v-for="(pos,n) in ticks" :key="pos" class="tick" :style="{left:x(pos)+'%', transform:'translateX('+(columns?-50:n===0?0:n===6?-100:-50)+'%)'}">{{ tick(series[pos].date) }}</span>
      <div v-if="index!==undefined" class="guide" :style="{left:x(index)+'%'}">
        <div class="tip" :class="{left:index>last/2}" aria-live="polite">
          <strong>{{ tick(series[index].date) }}</strong>
          <div v-for="s in visible" :key="s.key" class="spread">{{ s.name }} <b>{{ series[index][s.key] }}</b></div>
        </div>
      </div>
    </div>
    <div class="legend line">
      <button v-for="s in lines" :key="s.key" class="line" :aria-pressed="!hidden.includes(s.key)" @click="toggle(s.key)">
        <span class="dot" :style="{background:s.fill}"/>{{ s.name }}
      </button>
    </div>
  </section>
</template>
<style scoped>
.activity { display:flex; flex-direction:column }
.panel-head { justify-content:flex-start; gap:16px }
.plot { position:relative; margin:14px 6px 45px 38px; min-height:172px; flex:auto }
.plot>svg { position:absolute; inset:0; width:100%; height:100%; overflow:visible }
.gridline { position:absolute; border-top:1px solid var(--line); width:100% }
.tick,.gridline span { position:absolute; white-space:nowrap; font-size:12px; color:var(--muted) }
.gridline span { right:calc(100% + 10px); top:0; transform:translateY(-50%) }
.tick { top:calc(100% + 10px) }
.legend { justify-content:center; gap:24px; font-size:13px }
.legend button { gap:7px; min-height:28px }
.legend button[aria-pressed=false] { opacity:.55; text-decoration:line-through }
.guide { position:absolute; inset-block:0; border-left:1px dashed var(--muted); pointer-events:none }
.tip { position:absolute; padding:12px; left:10px; top:10%; width:134px; background:var(--surface); border-radius:8px; border:1px solid var(--border); box-shadow:0 6px 20px #0001; font-size:13px }
.tip.left { left:auto; right:10px }
.tip .spread { margin-top:4px }
@media(max-width:1240px) { .tick:nth-of-type(even) {display:none} }
@media(max-width:760px) { .legend {gap:12px} .panel-head {gap:8px} .legend button {min-height:44px} }
@media(max-width:470px) { .panel-head .actions .icon:first-child {display:none} .plot {margin-left:28px} }
</style>
