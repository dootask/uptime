# Changelog

## 0.1.0

- Initial release of DooTask Service Uptime & Status Page (`uptime`) plugin.
- Added HTTP/HTTPS (with SSL expiry detection), TCP, DNS, and Heartbeat push monitoring with debounce retry threshold and SSRF metadata protection.
- Added automated incident creation & MTTR calculation, manual incident/maintenance announcements with timeline updates, and DooTask bot / optional `oncall` / `addTask` / menu badge integration.
- Added unauthenticated public 90-day SLA status page (`/apps/uptime/s/<slug>`) with `?embed=1` iframe mode and custom PNG/JPG/WebP/GIF branding logo.
- Added monthly SLA Excel (`.xlsx`) dual-worksheet export via 60-second short-lived download links.
