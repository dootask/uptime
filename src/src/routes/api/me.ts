import { createFileRoute } from '@tanstack/react-router'
import { handleMe } from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/me')({
  server: {
    handlers: {
      GET: ({ request }) => handleMe(request),
    },
  },
})
