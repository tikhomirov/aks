<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, Database, Download } from 'lucide-vue-next'
import { api, date, detail, download, field, filter, labels, memoryStates, memoryTypeGroups, offset, overview, perPage, project, resource, selectedFilter, types, type Memory } from '../shared'
import Filters from '../components/Filters.vue'
import Pager from '../components/Pager.vue'
import State from '../components/State.vue'
import Status from '../components/Status.vue'
const params = computed(()=>({project:project.value, q:field('q'), scope:field('scope'), type:field('type'),
  status:field('status','active'), offset:offset.value, limit:perPage.value}))
const {data,loading,error,reload} = resource(signal=>api<{items:Memory[];total:number}>('memory',params.value,undefined,signal),()=>JSON.stringify(params.value))
const showGlobalHint = computed(()=>!loading.value && !error.value && project.value!=='all' && params.value.scope==='global' && data.value?.total===0 && data.value.items.length===0)
function save() {
  download('memory',[['ID','Заголовок','Текст','Тип','Статус'],...(data.value?.items||[]).map(r=>[r.id,r.title,r.body,types[r.type],labels[r.status]])])
}
</script>
<template>
  <div class="stack">
    <Filters placeholder="Поиск по тексту…">
      <select aria-label="Тип записи" :value="field('type')" @change="selectedFilter('type',$event)">
        <option value="">Все типы</option>
        <optgroup v-for="group in memoryTypeGroups" :key="group.label" :label="group.label">
          <option v-for="key in group.values" :key="key" :value="key">{{ types[key] }}</option>
        </optgroup>
      </select>
      <select aria-label="Область записи" :value="field('scope')" @change="selectedFilter('scope',$event)">
        <option value="">Все области</option><option v-for="s in ['global','project','domain','task','agent']" :key="s" :value="s">{{ labels[s] }}</option>
      </select>
      <select aria-label="Статус записи" :value="params.status" @change="selectedFilter('status',$event)">
        <option value="all">Все статусы</option><option v-for="(title,key) in memoryStates" :key="key" :value="key">{{ title }}</option>
      </select>
    </Filters>
    <State :loading="loading" :error="error" @retry="reload">
      <section v-if="data" class="panel" :aria-busy="loading">
        <div class="panel-head">
          <h2><span class="tile"><Database/></span>Записи <small class="muted">{{ data.total }}</small></h2>
          <div class="actions">
            <button class="icon" aria-label="Скачать текущую страницу" title="Скачать текущую страницу в CSV" :disabled="!data.items.length" @click="save"><Download/></button>
            <div class="segments">
              <button :aria-pressed="params.status==='active'" @click="filter({status:undefined})">Активные</button>
              <button :aria-pressed="params.status==='proposed'" @click="filter({status:'proposed'})">На проверке · {{ overview?.totals.proposed }}</button>
            </div>
          </div>
        </div>
        <table class="responsive">
          <thead><tr><th>Запись</th><th style="width:17%">Тип</th><th style="width:15%">Проект</th><th style="width:17%">Статус</th><th style="width:14%">Обновлена</th><th style="width:4%"></th></tr></thead>
          <tbody><tr v-for="m in data.items" :key="m.id">
            <td><RouterLink :to="detail('memory',m.id)" class="row-link clamp">{{ m.title || m.body }}</RouterLink></td>
            <td>{{ types[m.type] }}</td><td>{{ m.project_code || m.project_name || labels[m.scope] }}</td>
            <td><Status :value="m.status"/></td><td>{{ date(m.updated_at,false) }}</td><td class="end"><ChevronRight/></td>
          </tr></tbody>
        </table>
        <State v-if="!data.items.length" empty="Подходящих записей нет"/>
        <div v-if="showGlobalHint" class="notice stack">
          <p>Выбраны проект и глобальная область. Можно снять фильтр проекта, не меняя остальные условия поиска.</p>
          <button type="button" class="text-link" @click="filter({project:undefined,page:field('page')||undefined})">Снять фильтр проекта и открыть глобальную память</button>
        </div>
        <Pager v-if="data.total>0" :total="data.total"/>
      </section>
    </State>
  </div>
</template>
