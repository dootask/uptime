import { createFileRoute } from '@tanstack/react-router'
import { handleExportSla } from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/exports/sla')({
  server: {
    handlers: {
      POST: ({ request }) => handleExportSla(request),
    },
  },
})
