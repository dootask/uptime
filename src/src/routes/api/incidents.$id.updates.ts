import { createFileRoute } from '@tanstack/react-router'
import { handleAddIncidentUpdate } from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/incidents/$id/updates')({
  server: {
    handlers: {
      POST: ({ request, params }) =>
        handleAddIncidentUpdate(request, params.id),
    },
  },
})
