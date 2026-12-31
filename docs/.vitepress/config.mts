import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type DefaultTheme, type MarkdownOptions } from 'vitepress'
import { MermaidMarkdown, MermaidPlugin } from 'vitepress-plugin-mermaid'

const docsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoDir = path.dirname(docsDir)
const repo = process.env.GITHUB_REPOSITORY ?? 'dmfh330/e2b-on-aks'
const branch = 'master'
const repoUrl = `https://github.com/${repo}`

// Same anchors as GitHub, so one #fragment works in both places.
const slugify = (title: string) =>
  title.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-')

type MarkdownIt = Parameters<NonNullable<MarkdownOptions['config']>>[0]

function repoMarkdown(md: MarkdownIt) {
  MermaidMarkdown(md, {})
  md.core.ruler.push('repo-markdown', (state) => {
    const tokens = state.tokens
    // The "English | 简体中文" line is for GitHub readers; the site has its own language menu.
    const at = tokens.findIndex(
      (t) => t.type === 'inline' && /^(\*\*English\*\* \| \[简体中文\]|\[English\]\(.*\) \| \*\*简体中文\*\*)/.test(t.content),
    )
    if (at > 0) tokens.splice(at - 1, 3)

    const page = path.join(docsDir, state.env.relativePath ?? '')
    for (const token of state.tokens.flatMap((t) => t.children ?? [])) {
      if (token.type !== 'link_open') continue
      const href = token.attrGet('href')
      if (!href || /^([a-z]+:|#|\/)/i.test(href)) continue
      const [target, anchor] = href.split('#')
      const file = path.resolve(path.dirname(page), decodeURI(target))
      const hash = anchor ? `#${anchor}` : ''
      if (path.relative(docsDir, file).startsWith('..')) {
        // Source code is not part of the site: link to it on GitHub.
        token.attrSet('href', `${repoUrl}/blob/${branch}/${path.relative(repoDir, file)}${hash}`)
      } else if (/(^|\/)README\.md$/.test(target)) {
        token.attrSet('href', target.replace(/README\.md$/, 'index.md') + hash)
      }
    }
  })
}

type Labels = [en: string, zh: string]

const sections: { text: Labels; items: [link: string, text: Labels][] }[] = [
  {
    text: ['Get started', '开始使用'],
    items: [
      ['quickstart', ['Quickstart', '快速开始']],
      ['deployment', ['Deployment', '部署']],
      ['verification', ['Multi-node verification', '多节点验收']],
      ['release', ['Release readiness', '发布准备']],
    ],
  },
  {
    text: ['Concepts', '架构与设计'],
    items: [
      ['architecture', ['Architecture', '架构']],
      ['cost', ['Cost', '成本']],
      ['abuse-monitoring', ['Abuse monitoring', '滥用监测']],
    ],
  },
  {
    text: ['Operate', '运维'],
    items: [
      ['operations', ['Operations', '运维手册']],
      ['advanced', ['Optional controls', '可选运维功能']],
      ['dashboard', ['Dashboard', 'Dashboard']],
      ['backup', ['Backup and recovery', '备份与恢复']],
      ['troubleshooting', ['Troubleshooting', '故障排查']],
    ],
  },
  {
    text: ['Field reports', '实测报告'],
    items: [
      ['reports/', ['Overview', '总览']],
      ['reports/multinode-eastus2', ['Multi-node (eastus2)', '多节点（eastus2）']],
      ['reports/pmu-guide', ['PMU guide', 'PMU 指南']],
    ],
  },
]

function theme(lang: 0 | 1): DefaultTheme.Config {
  const prefix = lang ? '/zh/' : '/'
  return {
    nav: [
      { text: ['Quickstart', '快速开始'][lang], link: `${prefix}quickstart` },
      { text: ['Architecture', '架构'][lang], link: `${prefix}architecture` },
      { text: ['Operations', '运维'][lang], link: `${prefix}operations` },
    ],
    sidebar: sections.map((s) => ({
      text: s.text[lang],
      items: s.items.map(([link, text]) => ({ text: text[lang], link: prefix + link })),
    })),
    editLink: {
      pattern: `${repoUrl}/edit/${branch}/docs/:path`,
      text: ['Edit this page on GitHub', '在 GitHub 上编辑此页'][lang],
    },
    ...(lang && {
      outline: { label: '本页目录', level: [2, 3] },
      docFooter: { prev: '上一页', next: '下一页' },
      darkModeSwitchLabel: '外观',
      sidebarMenuLabel: '目录',
      returnToTopLabel: '回到顶部',
      langMenuLabel: '切换语言',
    }),
  }
}

export default defineConfig(
  {
    title: 'E2B on AKS',
    // Keep the plugin's virtual config. The theme loads the component only on pages with diagrams.
    vite: { plugins: [{ ...MermaidPlugin(), transform: undefined }] },
    // GitHub Pages serves a project site below /<repository>/.
    base: `${process.env.DOCS_BASE ?? ''}/`,
    cleanUrls: true,
    srcExclude: ['**/node_modules/**'],
    rewrites: {
      'reports/README.md': 'reports/index.md',
      'zh/reports/README.md': 'zh/reports/index.md',
    },
    markdown: {
      anchor: { slugify },
      config: repoMarkdown,
    },
    locales: {
      root: { label: 'English', lang: 'en-US', description: 'Multi-node E2B on Azure Kubernetes Service', themeConfig: theme(0) },
      zh: { label: '简体中文', lang: 'zh-CN', description: '在 Azure Kubernetes Service 上部署多节点 E2B', themeConfig: theme(1) },
    },
    themeConfig: {
      outline: { level: [2, 3] },
      socialLinks: [{ icon: 'github', link: repoUrl }],
      search: {
        provider: 'local',
        options: {
          locales: {
            zh: {
              translations: {
                button: { buttonText: '搜索', buttonAriaLabel: '搜索' },
                modal: {
                  noResultsText: '没有找到结果',
                  resetButtonTitle: '清除',
                  footer: { selectText: '选择', navigateText: '切换', closeText: '关闭' },
                },
              },
            },
          },
        },
      },
    },
  },
)
