import { createFileRoute } from '@tanstack/react-router'
import { handlePublicHealth } from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/public/health')({
  server: {
    handlers: {
      GET: () => handlePublicHealth(),
    },
  },
})
