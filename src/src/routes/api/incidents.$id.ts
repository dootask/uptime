import { createFileRoute } from '@tanstack/react-router'
import {
  handleDeleteIncident,
  handleGetIncident,
} from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/incidents/$id')({
  server: {
    handlers: {
      GET: ({ request, params }) => handleGetIncident(request, params.id),
      DELETE: ({ request, params }) => handleDeleteIncident(request, params.id),
    },
  },
})
