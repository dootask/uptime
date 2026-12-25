import { createFileRoute } from '@tanstack/react-router'
import { handleGetPublicStatusPage } from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/public/status/$slug')({
  server: {
    handlers: {
      GET: ({ params }) => handleGetPublicStatusPage(params.slug),
    },
  },
})
