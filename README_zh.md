# 服务监控与状态页

7×24 自动巡检官网、业务系统与关键接口的在线状态，异常第一时间推送群告警，并对外提供透明的服务状态页。

<!-- github-only-start -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/preview_dark.png">
  <img alt="服务监控与状态页界面预览" src="docs/preview.png">
</picture>
<!-- github-only-end -->

## 核心功能

- **多类型服务定时巡检**：支持网站地址、业务接口与端口连通性检查，自定义巡检间隔、超时阈值与关键词校验。
- **异常与恢复即时机器人告警**：连续检测失败立即向 DooTask 群聊发送告警卡片，服务恢复后自动发送恢复通知。
- **可用率与响应耗时趋势**：直观查看 24 小时、7 天、30 天及 90 天可用率百分比与响应耗时波动曲线。
- **对外公开状态页与事件公告**：一键开放美观的服务状态页，遇到维护或故障时同步发布进展公告，安抚客户。
- **故障历史与一键转任务**：完整记录每次中断起止与持续时长，重要故障可一键转为 DooTask 复盘整改任务。

## 适用场景

- 运维与研发团队：官网、业务后台、对外接口 7×24 在线监控与故障预警
- SaaS 服务商：面向客户开放透明的系统运行状态页与计划维护通告
- 企业 IT：实时掌握内部 ERP、OA、邮箱等核心办公系统的可用状况

## 快速上手

1. 点击「添加监控项」，填写监控名称、目标地址、巡检周期与告警群聊。
2. 在总览页实时查看各项服务的在线状态、响应速度与历史可用率。
3. 如需对外公开运行状态，开启「状态页」并分享页面链接即可。

<!-- github-only-start -->
---

## 关于 DooTask

本插件为开源项目协作与即时通讯平台 **[DooTask](https://github.com/kuaifan/dootask)** 的官方生态应用，安装 DooTask 后即可在应用商店一键启用。

- 主程序源码：[https://github.com/kuaifan/dootask](https://github.com/kuaifan/dootask)
- 官方网站：[https://www.dootask.com](https://www.dootask.com)
<!-- github-only-end -->
