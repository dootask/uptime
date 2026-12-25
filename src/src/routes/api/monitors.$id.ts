import { createFileRoute } from '@tanstack/react-router'
import {
  handleDeleteMonitor,
  handleGetMonitor,
  handleUpdateMonitor,
} from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/monitors/$id')({
  server: {
    handlers: {
      GET: ({ request, params }) => handleGetMonitor(request, params.id),
      PATCH: ({ request, params }) => handleUpdateMonitor(request, params.id),
      DELETE: ({ request, params }) => handleDeleteMonitor(request, params.id),
    },
  },
})
