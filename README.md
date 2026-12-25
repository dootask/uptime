# Service Uptime & Status Page (`uptime`)

Enterprise service health monitoring, SSL certificate expiry alerting, incident/maintenance communication, and public 90-day SLA status page plugin for DooTask.

## Key Features

- **Multi-Protocol Active Probing**: Monitor `HTTP/HTTPS` (status code, response keyword, custom headers, automatic SSL certificate expiry check), `TCP` port reachability, `DNS` record verification, and passive `Heartbeat` push endpoints (`/api/public/push/<token>`).
- **Resilient Scheduling & SSRF Safety**: Configurable intervals (`60s / 180s / 300s / 600s`), timeouts, consecutive-failure debounce thresholds, pause/resume toggle, manual "Probe Now", and built-in cloud metadata SSRF blocking.
- **Incidents & Planned Maintenance**: Automatic incident creation and MTTR calculation on status flips, plus manual incident and maintenance window announcements with structured timeline updates (`Investigating → Identified → Monitoring → Resolved`).
- **DooTask Deep Integration**: Bot alert cards for outages and SSL expiry (`30 / 14 / 7` days) with deep-link buttons, optional `oncall` plugin integration, one-click `addTask` emergency/postmortem task creation, and unresolved incident menu badges.
- **Public 90-Day SLA Status Page & `?embed=1`**: Unauthenticated public status pages (`/apps/uptime/s/<slug>`) with 90-day daily uptime bars, custom branding logo (PNG/JPG/WebP/GIF only), incident timeline, and responsive `iframe` embed mode with `ResizeObserver` height sync.
- **True Excel (`.xlsx`) SLA Export**: Dual-worksheet `.xlsx` reports (Service SLA Summary + Incident Details) delivered via 60-second short-lived download links.
