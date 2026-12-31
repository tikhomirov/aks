<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Search, X } from 'lucide-vue-next'
import { api, detail, labels, link, matches, message, pages, project, projects, selected, type Page, type Task, type Memory, type Turn } from '../shared'
const emit = defineEmits(['close'])
const modal = ref<HTMLDialogElement>()
const query = ref('')
const loading = ref(false)
const error = ref('')
const found = ref<{kind:string;id:string|number;title:string}[]>([])
const menu = computed(()=> (Object.keys(pages) as Page[]).filter(key=>matches(query.value,pages[key].label)))
watch(query,(q,_,cleanup)=>{
  const controller = new AbortController()
  const {signal} = controller
  loading.value=!!q.trim()
  found.value=[]
  error.value=''
  const timer = window.setTimeout(async()=>{
    if (!q.trim()) return
    const params = {q,project:project.value,limit:6}
    try {
      const [tasks,memory,history] = await Promise.all([
        api<{items:Task[]}>('tasks',{project:project.value},undefined,signal),
        api<{items:Memory[]}>('memory',{...params,status:'all'},undefined,signal),
        api<{items:Turn[]}>('history',params,undefined,signal),
      ])
      if (signal.aborted) return
      found.value=[
        ...(selected.value?[selected.value]:projects.value).filter(p=>matches(q,p.name,p.code)).slice(0,5).map(p=>({kind:'project',id:p.id,title:p.name})),
        ...tasks.items.filter(t=>matches(q,t.id,t.description,t.assignee)).sort((a,b)=>b.updated_at-a.updated_at).slice(0,6).map(t=>({kind:'task',id:t.id,title:t.id+' · '+t.description})),
        ...memory.items.map(m=>({kind:'memory',id:m.id,title:m.title})),
        ...history.items.map(t=>({kind:'session',id:t.session_id,title:t.text})),
      ]
    } catch(e) { if (!signal.aborted) error.value=message(e) }
    finally { if (!signal.aborted) loading.value=false }
  },230)
  cleanup(()=>{clearTimeout(timer);controller.abort()})
})
onMounted(()=>modal.value?.showModal())
onUnmounted(()=>modal.value?.close())
</script>
<template>
  <dialog ref="modal" class="modal" aria-label="Поиск по AKS" @keydown.esc.prevent="emit('close')" @cancel="emit('close')" @click.self="emit('close')">
    <div class="line"><Search/><input v-model="query" type="search" name="search" aria-label="Поиск" placeholder="Проекты, задачи, память, сообщения…" autofocus autocomplete="off">
      <button class="icon" aria-label="Закрыть" @click="emit('close')"><X/></button>
    </div>
    <div class="results">
      <p v-if="loading" class="muted">Поиск…</p>
      <p v-else-if="error" class="error">{{ error }}</p>
      <p v-else-if="!found.length && !menu.length" class="muted">Ничего не найдено</p>
      <RouterLink v-for="(item,i) in found" :key="i" class="line" :to="detail(item.kind,item.id)" @click="emit('close')">
        <small class="muted">{{ labels[item.kind] }}</small><span class="truncate">{{ item.title }}</span>
      </RouterLink>
      <RouterLink v-for="key in menu" :key="key" class="line" :to="link(key)" @click="emit('close')">
        <component :is="pages[key].icon"/>{{ pages[key].label }}
      </RouterLink>
    </div>
  </dialog>
</template>
<style scoped>
.modal { margin:10dvh auto auto }
.results { margin-top:16px }
.results a { min-height:44px; padding:7px 10px; border-radius:7px }
.results a:hover { background:var(--hover) }
small { width:56px; flex:none }
</style>
