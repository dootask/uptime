import { createFileRoute } from '@tanstack/react-router'
import {
  handleCreateIncident,
  handleListIncidents,
} from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/incidents')({
  server: {
    handlers: {
      GET: ({ request }) => handleListIncidents(request),
      POST: ({ request }) => handleCreateIncident(request),
    },
  },
})
