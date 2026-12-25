import { defineTask } from 'nitro/task'
import { runProbeTick } from '#/lib/notifications'

export default defineTask({
  meta: {
    name: 'uptime:probe-tick',
    description:
      '每分钟按配置间隔执行主动探活、检查心跳超时与 SSL 证书到期预警',
  },
  async run() {
    const result = await runProbeTick()
    if (
      result.probed > 0 ||
      result.flippedDown > 0 ||
      result.flippedUp > 0 ||
      result.sslAlerts > 0
    ) {
      console.log('[uptime] probe-tick:', JSON.stringify(result))
    }
    return { result }
  },
})
