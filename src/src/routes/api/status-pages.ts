import { createFileRoute } from '@tanstack/react-router'
import {
  handleCreateStatusPage,
  handleListStatusPages,
} from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/status-pages')({
  server: {
    handlers: {
      GET: ({ request }) => handleListStatusPages(request),
      POST: ({ request }) => handleCreateStatusPage(request),
    },
  },
})
