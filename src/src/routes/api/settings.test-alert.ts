import { createFileRoute } from '@tanstack/react-router'
import { handleTestAlert } from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/settings/test-alert')({
  server: {
    handlers: {
      POST: ({ request }) => handleTestAlert(request),
    },
  },
})
