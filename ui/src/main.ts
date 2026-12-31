import { createApp } from 'vue'
import App from './App.vue'
import { router } from './shared'
import '@fontsource-variable/manrope'
import './style.css'

const app = createApp(App)
app.use(router)
router.isReady().then(() => app.mount('#app'))
