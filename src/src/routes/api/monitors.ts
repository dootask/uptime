import { createFileRoute } from '@tanstack/react-router'
import { handleCreateMonitor, handleListMonitors } from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/monitors')({
  server: {
    handlers: {
      GET: ({ request }) => handleListMonitors(request),
      POST: ({ request }) => handleCreateMonitor(request),
    },
  },
})
