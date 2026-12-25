import { createFileRoute } from '@tanstack/react-router'
import { handleGetPublicLogo } from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/public/logos/$id')({
  server: {
    handlers: {
      GET: ({ params }) => handleGetPublicLogo(params.id),
    },
  },
})
