import { createFileRoute } from '@tanstack/react-router'
import { handleUploadLogo } from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/logos')({
  server: {
    handlers: {
      POST: ({ request }) => handleUploadLogo(request),
    },
  },
})
