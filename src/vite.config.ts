import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

const config = defineConfig({
  base: '/apps/uptime/',
  resolve: { tsconfigPaths: true },
  plugins: [
    nitro({
      baseURL: '/',
      rollupConfig: { external: [/^@sentry\//] },
      experimental: { tasks: true },
      tasks: {
        'uptime:probe-tick': {
          handler: fileURLToPath(
            new URL('./src/tasks/probe-tick.ts', import.meta.url),
          ),
          description:
            '每分钟按配置间隔执行主动探活、检查心跳超时与 SSL 证书到期预警',
        },
      },
      scheduledTasks: {
        '* * * * *': ['uptime:probe-tick'],
      },
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
})

export default config
