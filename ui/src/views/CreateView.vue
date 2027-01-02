<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, nextTick } from 'vue'
import { ArrowLeft, Check, Database, ListChecks, LoaderCircle, SquareCheckBig } from 'lucide-vue-next'
import { api, field, link, message, projectKey, projects, refresh, router, selected, labels, types, memoryTypeGroups, memoryTypeHelp, type Task, type Memory } from '../shared'
import Steps from '../components/Steps.vue'
import Status from '../components/Status.vue'

const kind = ref(field('kind')==='memory' ? 'memory' : 'task')
const step = ref(['memory','task'].includes(field('kind'))?2:1)
const isTask = computed(()=>kind.value==='task')
const options = computed(()=>projects.value.filter(p=>!isTask.value || p.code))
const target = ref(selected.value?.id || '')
const description = ref('')
const type = ref('fact')
const category = ref('code')
const scope = ref(projects.value.length?'project':'global')
const status = ref('active')
const title = ref('')
const text = ref('')
const error = ref('')
const result = ref<{id:string|number;status:string;warning?:string;action?:string}>()
const saving = ref(false)
const heading = ref<HTMLElement>()
const local = computed(()=>isTask.value || scope.value==='project')
const chosen = computed(()=>options.value.find(p=>p.id===target.value))
const dirty = computed(()=>step.value!==4 && !!(description.value || title.value || text.value))
const review = computed(()=>isTask.value ? [
  ['Проект',chosen.value?.name],['Тип задачи',labels[category.value]],['Описание',description.value.trim()],
] : [
  ['Область',local.value?chosen.value?.name:'Глобальная'],['Тип',types[type.value]],
  ['Заголовок',title.value.trim() || 'Из текста записи'],['Текст',text.value.trim()],['Статус',labels[status.value]],
])
function warn(e:BeforeUnloadEvent) {
  if (dirty.value) e.preventDefault()
}
onMounted(()=>window.addEventListener('beforeunload',warn))
const removeGuard = router.beforeEach((to,from)=>to.fullPath===from.fullPath || (!saving.value && (!dirty.value || window.confirm('Выйти без сохранения введённых данных?'))))
onUnmounted(()=>{ removeGuard(); window.removeEventListener('beforeunload',warn) })
async function move(to:number) {
  error.value=''
  step.value=to
  await nextTick()
  heading.value?.focus({preventScroll:true})
  window.scrollTo(0,0)
}
async function submit() {
  if (saving.value || step.value===4) return
  if (step.value===2) {
    if (local.value && !chosen.value) { error.value='Выберите проект.'; return }
    if (!(isTask.value ? description.value : text.value).trim()) { error.value=isTask.value?'Укажите описание задачи.':'Введите текст записи.';return }
  }
  if (step.value<3) return move(step.value+1)
  saving.value=true
  error.value=''
  try {
    if (isTask.value) {
      const {task,warning}=await api<{task:Task;warning?:string}>('tasks',{},{
        project:target.value,description:description.value.trim(),kind:category.value,
      })
      result.value={id:task.id,status:task.status,warning}
    } else {
      const {memory,action}=await api<{memory:Memory;action:string}>('memory',{},{
        project:local.value?target.value:undefined,scope:scope.value,status:status.value,type:type.value,
        title:title.value.trim(),text:text.value.trim(),
      })
      result.value={id:memory.id,status:memory.status,action}
    }
    await move(4)
    refresh()
  } catch(e) { error.value=message(e) }
  finally { saving.value=false }
}
</script>
<template>
  <form @submit.prevent="submit" class="stack wizard">
    <section class="panel progress">
      <Steps :names="['Начало','Тип','Данные','Проверка','Готово']" :current="step"/>
    </section>
    <section class="panel stack">
      <h1 ref="heading" tabindex="-1" :class="{sr:step===4}">
        {{ ['','Что хотите создать?',isTask?'Новая задача':'Новая запись в памяти','Проверьте данные', 'Готово'][step] }}
      </h1>
      <template v-if="step===1">
        <div class="choices">
          <button v-for="choice in ['task','memory']" :key="choice" type="button" class="line" :aria-pressed="kind===choice" @click="kind=choice">
            <ListChecks v-if="choice==='task'"/><Database v-else/>
            {{ choice==='task'?'Задача':'Запись в памяти' }}<Check v-if="kind===choice"/>
          </button>
        </div>
      </template>
      <template v-if="step===2">
        <div v-if="!isTask" class="split">
          <label class="field">Область<select v-model="scope" name="scope"><option value="project">Проект</option><option value="global">Глобальная</option></select></label>
          <label class="field" for="memory-type">
            <span id="memory-type-label">Тип записи</span>
            <select id="memory-type" v-model="type" name="type" aria-labelledby="memory-type-label" aria-describedby="memory-type-help">
              <optgroup v-for="group in memoryTypeGroups" :key="group.label" :label="group.label">
                <option v-for="key in group.values" :key="key" :value="key">{{ types[key] }}</option>
              </optgroup>
            </select>
            <small id="memory-type-help" class="muted" aria-live="polite">{{ memoryTypeHelp[type] }} Тип не определяет статус, достоверность или полномочия.</small>
          </label>
        </div>
        <label v-if="local" class="field">Проект
          <select v-model="target" name="project" required>
            <option value="" disabled>Выберите проект…</option>
            <option v-for="p in options" :key="p.id" :value="p.id">{{ p.code ? p.code+' · ':'' }}{{ p.name }}</option>
          </select>
          <small v-if="!options.length" class="muted">Зарегистрируйте проект в его каталоге командой <code>aks project init --code ABC</code>.</small>
        </label>
        <template v-if="isTask">
          <div class="field">
            <p>Тип задачи</p>
            <div class="segments"><button v-for="key in ['code','docs','non-code']" type="button" :key="key" :aria-pressed="category===key" @click="category=key">{{ labels[key] }}</button></div>
          </div>
          <label class="field">Описание задачи
            <input v-model="description" name="description" required maxlength="100" placeholder="Например, добавить экспорт отчёта…">
            <small class="muted">{{ description.length }} / 100</small>
          </label>
          <p v-if="category==='code'" class="notice">Для задач с кодом AKS проверит критерии готовности и тесты. До прохождения проверок задача может получить статус «Заблокирована».</p>
        </template>
        <template v-else>
          <label class="field">Заголовок (необязательно)<input v-model="title" name="title" placeholder="Краткое название…"></label>
          <label class="field">Текст записи<textarea v-model="text" name="text" required placeholder="Что важно запомнить…" @keydown.ctrl.enter.prevent="submit" @keydown.meta.enter.prevent="submit"></textarea></label>
          <div class="segments">
            <button type="button" :aria-pressed="status==='active'" @click="status='active'">Сразу в память</button>
            <button type="button" :aria-pressed="status==='proposed'" @click="status='proposed'">На проверку</button>
          </div>
        </template>
      </template>
      <dl v-if="step===3"><div v-for="[key,value] in review" :key="key"><dt>{{ key }}</dt><dd class="pre">{{ value }}</dd></div></dl>
      <div v-if="step===4 && result" class="success">
        <span class="tile"><SquareCheckBig/></span>
        <h2>{{ isTask ? 'Задача '+result.id+' создана' : result.action==='reinforced'?'Запись уже есть в памяти':'Запись сохранена' }}</h2>
        <Status :value="result.status"/>
        <p v-if="result.warning" class="notice pre">{{ result.warning }}</p>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div v-if="step!==4" class="spread">
        <button type="button" class="back" :disabled="saving" @click="step===1?router.push(link('overview')):move(step-1)"><ArrowLeft/>Назад</button>
        <button class="btn primary" :disabled="saving"><LoaderCircle v-if="saving" class="spin"/>{{ step===3 ? (isTask?'Создать задачу':'Сохранить запись'):'Продолжить' }}</button>
      </div>
    </section>
    <div v-if="step===4 && result" class="spread">
      <RouterLink class="back" :to="link('overview')"><ArrowLeft/>К обзору</RouterLink>
      <RouterLink class="btn primary" :to="link(isTask?'tasks':'memory',{project:chosen && local?projectKey(chosen):undefined,open:kind,id:result.id,status:isTask?undefined:result.status})">{{ isTask?'Открыть задачу':'Открыть запись' }}</RouterLink>
    </div>
  </form>
</template>
<style scoped>
:global(.workspace.narrow) { max-width:840px; padding-top:clamp(28px,9vh,112px) }
.wizard { gap:clamp(20px,2.5vw,40px); font-size:16px }
.progress { padding-block:24px }
.wizard h1 { font-size:24px }
.wizard h1:focus { outline:none }
.field .segments { margin-top:7px }
.choices { display:grid; gap:14px }
.choices button { width:100%; min-height:52px; border-radius:8px; background:var(--bg); border:1px solid transparent; padding:12px 16px }
.choices button:hover { border-color:var(--border) }
.choices button[aria-pressed=true] { border-color:#90b87d; background:color-mix(in srgb,var(--green) 18%,var(--surface)) }
.choices svg:nth-child(2) { margin-left:auto }
.success { display:flex; align-items:center; flex-direction:column; gap:20px; padding:20px 0; text-align:center }
.success .tile { border-radius:50%; width:50px; height:50px; box-shadow:0 0 0 10px #b6dfa247 }
.success .tile svg { width:27px; height:27px }
.success h2 { font-size:28px }
.wizard .btn { min-height:50px }
@media(max-width:600px){.wizard { font-size:14px }.wizard h1 { font-size:21px }}
</style>
