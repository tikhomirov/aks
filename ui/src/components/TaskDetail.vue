<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Clock3, FileText, MessageSquare, Pencil, ShieldCheck } from 'lucide-vue-next'
import { api, date, labels, link, message, notify, project, refresh, resource, taskStates, type Task } from '../shared'
import State from './State.vue'
import Status from './Status.vue'
import Steps from './Steps.vue'

interface FullTask extends Task {
  comments:{id:number;author:string;created_at:number;body:string}[]
  artifacts:{id:number;name:string;path:string}[]
  events:{id:number;action:string;to_status:string;created_at:number;note:string}[]
  tracker_links:{id:number;provider:string;external_key:string;sync_state:string}[]
  report_path?:string
  tdd:{required:boolean;tests_pass:boolean;checks_passed:boolean;coverage_percent:number|null;verifier?:{status:string};runs:{name:string;status:string;run_id:string}[]}
}
const props = defineProps<{id:string}>()
const path = 'tasks/'+encodeURIComponent(props.id)
const {data,loading,error,reload} = resource(signal=>api<{task:FullTask}>(path,{project:project.value},undefined,signal))
const task = computed(()=>data.value?.task)
const next:Record<string,string[]> = { planned:['in_progress','cancelled'], in_progress:['blocked','done','cancelled'],blocked:['in_progress','done','cancelled'] }
const verbs:Record<string,string> = {in_progress:'Взять в работу',blocked:'Заблокировать',done:'Завершить',cancelled:'Отменить задачу'}
const events:Record<string,string> = {created:'Создана',planned:'Запланирована',started:'В работе',assigned:'Изменено назначение',unblocked:'Разблокирована',blocked:'Заблокирована',reopened:'Открыта повторно',done:'Завершена',cancelled:'Отменена'}
const status = ref('')
const note = ref('')
const comment = ref('')
const assigning = ref(false)
const assignee = ref('')
const busy = ref(false)
const failure = ref('')
const warning = ref('')
watch(task,t=>{assignee.value=t?.assignee || ''})
const positions:Record<string,number> = {planned:0,in_progress:1,blocked:2,done:3,not_done:3,cancelled:3}
async function save(op:'status'|'assign'|'comments') {
  if (!task.value || busy.value) return
  failure.value=''
  warning.value=''
  busy.value=true
  try {
    const body = op==='assign'?{assignee:assignee.value}:op==='comments'?{text:comment.value}:{status:status.value,note:note.value}
    const result = await api<{warning?:string}>(path+'/'+op,{},{
      project:task.value.project_id, expectedRevision:task.value.revision,...body,
    })
    warning.value=result.warning || ''
    if (op==='assign') assigning.value=false
    if (op==='status') {status.value='';note.value=''}
    if (op==='comments') comment.value=''
    notify(op==='comments'?'Комментарий добавлен':'Задача обновлена')
    refresh()
  } catch(e) { failure.value=message(e) }
  finally { busy.value=false }
}
</script>
<template>
  <State :error="error" :loading="loading && !data" @retry="reload">
    <div v-if="task" class="stack">
      <section class="panel stack">
        <div class="spread">
          <div class="line"><h2>{{ task.id }}</h2><Status :value="task.status"/></div>
          <RouterLink :to="link('tasks',{project:task.project_code})" class="text-link">{{ task.project_name }}</RouterLink>
        </div>
        <h1>{{ task.description }}</h1>
        <Steps :names="['Создана','В работе',task.status==='blocked'?'Блокировка':'Проверка',positions[task.status]===3?taskStates[task.status]:'Итог']" :current="positions[task.status]"/>
        <dl>
          <div><dt>Тип задачи</dt><dd>{{ labels[task.kind] || task.kind || '—' }}</dd></div>
          <div><dt>Исполнитель</dt><dd>
            <button v-if="!assigning" class="line" @click="assigning=true">{{ task.assignee || 'Назначить' }} <Pencil/></button>
            <form v-else class="line wrap" @submit.prevent="save('assign')">
              <input v-model="assignee" aria-label="Имя исполнителя" name="assignee" placeholder="Имя или ID агента…" maxlength="120">
              <button class="btn compact" :disabled="busy">Сохранить</button>
              <button type="button" class="text-link" @click="assigning=false;assignee=task.assignee || ''">Отмена</button>
            </form>
          </dd></div>
          <div v-if="task.role"><dt>Роль</dt><dd>{{ task.role }}</dd></div>
          <div><dt>Создана</dt><dd>{{ date(task.created_at) }}</dd></div>
          <div><dt>Обновлена</dt><dd>{{ date(task.updated_at) }}</dd></div>
          <div v-if="task.score!=null"><dt>Оценка</dt><dd>{{ task.score }} / 10</dd></div>
          <div v-if="task.report_path"><dt>Отчёт</dt><dd>{{ task.report_path }}</dd></div>
          <div v-for="t in task.tracker_links" :key="t.id"><dt>{{ t.provider }}</dt><dd>{{ t.external_key }} · {{ t.sync_state }}</dd></div>
        </dl>
        <div v-if="!status && next[task.status]" class="line wrap">
          <button v-for="s in next[task.status]" :key="s" class="btn" :class="{reject:s==='cancelled'}" @click="status=s;failure=''">{{ verbs[s] }}</button>
        </div>
        <form v-if="status" class="notice stack" @submit.prevent="save('status')">
          <strong>{{ verbs[status] }} · {{ task.id }}</strong>
          <input v-if="status!=='done'" v-model="note" name="note" aria-label="Комментарий к смене статуса" placeholder="Причина или комментарий…">
          <div class="line">
            <button class="btn primary" :disabled="busy">Подтвердить</button>
            <button type="button" class="btn" @click="status='';failure=''">Назад</button>
          </div>
        </form>
        <p v-if="warning" class="notice pre">{{ warning }}</p>
        <p v-if="failure" class="error pre" role="alert">{{ failure }}</p>
      </section>
      <div class="split">
        <section class="panel">
          <div class="panel-head"><h2><span class="tile"><ShieldCheck/></span>Проверки</h2></div>
          <dl>
            <div><dt>TDD</dt><dd>{{ task.tdd.required?'Обязательно':'Не требуется' }}</dd></div>
            <div><dt>Тесты</dt><dd>{{ task.tdd.tests_pass?'Пройдены':'Нет подтверждения' }}</dd></div>
            <div><dt>Покрытие</dt><dd>{{ task.tdd.coverage_percent==null?'—':task.tdd.coverage_percent+'%' }}</dd></div>
            <div v-if="task.tdd.verifier"><dt>Проверяющий</dt><dd>{{ task.tdd.verifier.status }}</dd></div>
          </dl>
          <div v-for="run in task.tdd.runs.slice(-8)" :key="run.run_id" class="list-row"><span>{{ run.name }}</span><span class="muted">{{ run.status }}</span></div>
          <div v-for="file in task.artifacts" :key="file.id" class="list-row"><FileText/>{{ file.name }} {{ file.path }}</div>
        </section>
        <section class="panel">
          <div class="panel-head"><h2><span class="tile"><MessageSquare/></span>Комментарии</h2></div>
          <div v-for="c in task.comments" :key="c.id" class="comment"><small class="muted">{{ c.author || 'AKS' }} · {{ date(c.created_at) }}</small><p class="pre">{{ c.body }}</p></div>
          <form @submit.prevent="save('comments')">
            <textarea v-model="comment" name="comment" aria-label="Комментарий" placeholder="Новый комментарий…" required @keydown.ctrl.enter.prevent="save('comments')" @keydown.meta.enter.prevent="save('comments')"></textarea>
            <button class="btn compact" :disabled="busy">Добавить комментарий</button>
          </form>
        </section>
      </div>
      <section class="panel">
        <div class="panel-head"><h2><span class="tile"><Clock3/></span>История задачи</h2></div>
        <div v-for="e in [...task.events].reverse()" :key="e.id" class="list-row wrap">
          <small class="muted">{{ date(e.created_at) }}</small>
          <span>{{ events[e.action] || taskStates[e.to_status] || e.action }}</span>
          <small class="muted pre">{{ e.note }}</small>
        </div>
      </section>
    </div>
  </State>
</template>
<style scoped>
.comment,textarea {margin-bottom:12px}
.split dt {flex-basis:40%}
h1 {font-size:clamp(22px,1.8vw,28px)}
</style>
