import { createFileRoute } from '@tanstack/react-router'
import {
  handleGetSettings,
  handleUpdateSettings,
} from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/settings')({
  server: {
    handlers: {
      GET: ({ request }) => handleGetSettings(request),
      PATCH: ({ request }) => handleUpdateSettings(request),
    },
  },
})
