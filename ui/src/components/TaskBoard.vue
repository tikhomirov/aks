<script setup lang="ts">
import { computed } from 'vue'
import { detail, taskStates, type Task } from '../shared'
import Status from './Status.vue'

const props = defineProps<{items:Task[]; pageItems:Task[]}>()
const statuses = ['planned','in_progress','blocked','done','not_done','cancelled']
const groups = computed(() => {
  const known = statuses.map(status => ({
    status:status as string|null,
    label:taskStates[status],
    total:props.items.filter(t=>t.status===status).length,
    cards:props.pageItems.filter(t=>t.status===status),
  }))
  const other = props.items.filter(t=>!statuses.includes(t.status))
  if (other.length) known.push({
    status:null,label:'Другие статусы',total:other.length,
    cards:props.pageItems.filter(t=>!statuses.includes(t.status)),
  })
  return known
})
</script>
<template>
  <section class="task-board" aria-label="Доска задач">
    <header class="board-summary">
      <h3>Доска · только просмотр</h3>
      <p class="muted small">Карточки текущей страницы. Счётчики — отфильтрованные загруженные задачи.</p>
      <p>Показано {{ pageItems.length }} из {{ items.length }}</p>
    </header>
    <div class="board-grid">
      <section v-for="group in groups" :key="group.status ?? 'other'" :aria-label="group.label" class="board-column">
        <h3>{{ group.label }}</h3>
        <p class="muted small">Показано {{ group.cards.length }} из {{ group.total }}</p>
        <ul v-if="group.cards.length" class="board-cards">
          <li v-for="task in group.cards" :key="task.id" class="board-card">
            <small class="muted">{{ task.id }}</small>
            <RouterLink class="board-link" :to="detail('task',task.id)">{{ task.description }}</RouterLink>
            <small class="muted">{{ task.assignee || task.role || '—' }}</small>
            <small v-if="task.project_code || task.project_name" class="muted">{{ task.project_code || task.project_name }}</small>
            <Status v-if="group.status===null" :value="task.status"/>
          </li>
        </ul>
        <p v-else class="muted small">На этой странице нет карточек</p>
      </section>
    </div>
  </section>
</template>
<style scoped>
.task-board { display:grid; gap:16px; min-width:0 }
.board-summary { display:grid; gap:6px }
.board-summary p,.board-column p { margin:0 }
.board-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr)); gap:12px }
.board-column { min-width:0; border:1px solid var(--border); border-radius:10px; padding:12px; background:var(--bg); display:grid; gap:8px; align-content:start }
.board-cards { display:grid; gap:8px; list-style:none; margin:0; padding:0 }
.board-card { display:grid; min-width:0; gap:5px; background:var(--surface); padding:10px; border:1px solid var(--border); border-radius:8px; overflow-wrap:anywhere }
.board-link { color:var(--link); font-weight:550; overflow-wrap:anywhere }
.board-link:focus-visible { outline:2px solid var(--link); outline-offset:2px }
</style>
