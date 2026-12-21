import { defineConfig } from 'wxt'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'

// 站点域名由用户在设置里填写，因此只用可选主机权限，安装时不申请全站访问。
export default defineConfig({
  modules: ['@wxt-dev/module-react', '@wxt-dev/auto-icons'],
  autoIcons: {
    baseIconPath: path.resolve('assets/icon.svg'),
  },
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: ({ browser }) => ({
    name: 'NextNav 收藏助手',
    description: '把当前页面收藏到自建的 NextNav，并快速打开导航链接。',
    permissions: ['storage', 'activeTab', 'contextMenus', 'clipboardRead'],
    // Firefox 把可选主机权限放在 optional_permissions 中。
    ...(browser === 'firefox'
      ? {
          optional_permissions: ['http://*/*', 'https://*/*', 'bookmarks'],
          browser_specific_settings: {
            gecko: {
              id: 'nextnav@local',
              // 数据仅写入用户自建站点，不向开发者或第三方收集。
              data_collection_permissions: { required: ['none'] },
            },
          },
        }
      : {
          optional_permissions: ['bookmarks'],
          optional_host_permissions: ['http://*/*', 'https://*/*'],
        }),
    action: {
      default_title: 'NextNav',
    },
    commands: {
      'save-current-page': {
        suggested_key: { default: 'Alt+Shift+S' },
        description: '收藏当前页面',
      },
    },
  }),
})
