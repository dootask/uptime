import { createFileRoute } from '@tanstack/react-router'
import {
  handleDeleteStatusPage,
  handleUpdateStatusPage,
} from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/status-pages/$id')({
  server: {
    handlers: {
      PATCH: ({ request, params }) =>
        handleUpdateStatusPage(request, params.id),
      DELETE: ({ request, params }) =>
        handleDeleteStatusPage(request, params.id),
    },
  },
})
