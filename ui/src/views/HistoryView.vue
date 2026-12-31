<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, History } from 'lucide-vue-next'
import { api, date, detail, field, filter, labels, project, projectName, resource, selectedFilter, type Session, type Turn } from '../shared'
import Filters from '../components/Filters.vue'
import State from '../components/State.vue'
import Pager from '../components/Pager.vue'

const messages = computed(()=>!!(field('q') || field('role') || field('view')==='turns'))
const params = computed(()=>({project:project.value,q:field('q'),agent:field('agent'),role:field('role'),view:messages.value?'turns':'sessions',
  offset:30*Math.max(0,Number(field('page','1'))-1),limit:50}))
const {data,loading,error,reload} = resource(signal=>api<{items:Turn[];sessions:Session[];total:number;agents:string[]}>('history',params.value,undefined,signal),()=>JSON.stringify(params.value))
</script>
<template>
  <div class="stack">
    <Filters placeholder="Поиск по сообщениям…">
      <select aria-label="Агент" :value="field('agent')" @change="selectedFilter('agent',$event)">
        <option value="">Все агенты</option><option v-for="name in data?.agents" :key="name">{{ name }}</option>
      </select>
      <select aria-label="Автор" :value="field('role')" @change="selectedFilter('role',$event)">
        <option value="">Все авторы</option><option v-for="name in ['user','assistant','tool','system']" :key="name" :value="name">{{ labels[name] }}</option>
      </select>
    </Filters>
    <State :loading="loading && !data" :error="error" @retry="reload">
      <section v-if="data" class="panel">
        <div class="panel-head">
          <h2><span class="tile"><History/></span>{{ messages?'Сообщения':'Сессии' }} <small class="muted">{{ messages?'до 50 результатов':data.total }}</small></h2>
          <div class="segments">
            <button :aria-pressed="!messages" @click="filter({q:undefined,role:undefined,view:undefined})">Сессии</button>
            <button :aria-pressed="messages" @click="filter({view:'turns'})">Сообщения</button>
          </div>
        </div>
        <table v-if="!messages" class="responsive">
          <thead><tr><th>Сессия</th><th style="width:16%">Агент</th><th style="width:20%">Проект</th><th style="width:19%">Начало</th><th style="width:4%"></th></tr></thead>
          <tbody><tr v-for="s in data.sessions" :key="s.id">
            <td><RouterLink class="row-link clamp" :to="detail('session',s.id)">{{ s.title || s.id }}</RouterLink><small class="muted">{{ s.model }}</small></td>
            <td>{{ s.agent }}</td><td>{{ projectName(s.project_id) }}</td><td>{{ date(s.started_at||s.created_at) }}</td><td class="end"><ChevronRight/></td>
          </tr></tbody>
        </table>
        <template v-else>
          <RouterLink v-for="t in data.items" :key="t.id" :to="detail('session',t.session_id)" class="list-row">
            <div><small class="muted">{{ t.agent }} · {{ labels[t.role] || t.role }} · {{ date(t.ts) }}</small><p class="clamp">{{ t.text }}</p></div><ChevronRight/>
          </RouterLink>
        </template>
        <State v-if="!(messages ? data.items : data.sessions).length" empty="Ничего не найдено"/>
        <Pager v-if="!messages" :total="data.total" :size="30"/>
      </section>
    </State>
  </div>
</template>
<style scoped>.list-row {align-items:center;justify-content:space-between}.list-row:hover p {color:var(--link)}.clamp{margin:5px 0}</style>
