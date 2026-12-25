# 更新日志

## 0.1.0

- 首次发布 DooTask「服务巡检与状态页（`uptime`）」插件。
- 支持 HTTP/HTTPS（自动检测 SSL 证书剩余天数）、TCP 端口、DNS 解析与 Heartbeat 心跳推入四类监控，内置连续失败防抖与云元数据 SSRF 拦截。
- 支持状态翻转自动建单与 MTTR 统计、故障通告与计划维护窗口时间线、DooTask 机器人告警、可选 `oncall` 值班联动、一键 `addTask` 创建应急/复盘任务及未解决故障数菜单角标同步。
- 支持免登录公开 90 天 SLA 状态页（`/apps/uptime/s/<slug>`）、`?embed=1` 透明 iframe 嵌入模式与品牌 Logo 自定义（仅允许 png/jpg/webp/gif）。
- 支持月度 SLA 双工作表真 Excel（`.xlsx`）报表导出（60 秒一次性短链安全下载）。
