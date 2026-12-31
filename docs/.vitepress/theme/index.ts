import { defineClientComponent, type Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('Mermaid', defineClientComponent(() => import('vitepress-plugin-mermaid/Mermaid.vue')))
  },
} satisfies Theme
