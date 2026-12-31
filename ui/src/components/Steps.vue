<script setup lang="ts">
import { Check } from 'lucide-vue-next'
defineProps<{names:string[];current:number}>()
</script>
<template>
  <ol class="steps">
    <li v-for="(label,i) in names" :key="i" :class="{reached:i<=current,done:i<current}" :aria-current="i===current?'step':undefined">
      <span>{{ label }}</span><div><Check v-if="i<current"/><i v-else/></div>
    </li>
  </ol>
</template>
<style scoped>
.steps { display:flex; justify-content:space-between; margin:0; padding:0; list-style:none }
li { display:flex; flex-direction:column; gap:13px; align-items:center; flex:1; position:relative; font-size:15px; text-align:center; min-width:0 }
li:first-child,li:last-child { flex:.5 }
li:first-child { align-items:start; text-align:left }
li:last-child { align-items:end; text-align:right }
li:not(:first-child)::before,li:not(:last-child)::after {content:'';position:absolute;bottom:11px;width:50%;height:6px;background:var(--line)}
li::before {left:0} li::after {right:0}
li:first-child::after,li:last-child::before {width:calc(100% - 14px)}
li.reached:not(:first-child)::before, li.done:not(:last-child)::after {background:#98bd85}
li div { position:relative; margin-top:auto; display:grid;place-items:center; z-index:1; border-radius:50%;height:28px;width:28px;border:1px solid #aebcc1;background:var(--bg);color:#18231a }
i { border-radius:50%;width:11px;height:11px;background:#b6c8ce }
li.reached div { background:#e1f4d0; border-color:#81a670 }
li.done div {background:var(--green)}
li.reached i {background:#9abd86}
@media(max-width:580px){li{font-size:11px}li:first-child,li:last-child{flex:.75}}
</style>
