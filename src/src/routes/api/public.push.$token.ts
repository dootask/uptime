import { createFileRoute } from '@tanstack/react-router'
import { handlePublicHeartbeatPush } from '#/lib/handlers/uptime'

export const Route = createFileRoute('/api/public/push/$token')({
  server: {
    handlers: {
      GET: ({ request, params }) =>
        handlePublicHeartbeatPush(request, params.token),
      POST: ({ request, params }) =>
        handlePublicHeartbeatPush(request, params.token),
    },
  },
})
