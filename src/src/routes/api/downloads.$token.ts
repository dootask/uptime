import { createFileRoute } from '@tanstack/react-router'
import { handleConsumeDownload } from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/downloads/$token')({
  server: {
    handlers: {
      GET: ({ params }) => handleConsumeDownload(params.token),
    },
  },
})
