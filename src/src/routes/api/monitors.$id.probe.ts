import { createFileRoute } from '@tanstack/react-router'
import { handleProbeMonitorNow } from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/monitors/$id/probe')({
  server: {
    handlers: {
      POST: ({ request, params }) => handleProbeMonitorNow(request, params.id),
    },
  },
})
