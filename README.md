# Spartan OS Data / Spartan OS 公开数据站

This repository will host the Spartan OS public data site.

本仓库将用于托管 Spartan OS 公开数据站。

Pages: https://linzhaoli8431-ship-it.github.io/spartan-os-data/

## 异常标记 / Anomaly flags

The core-metrics page marks an outlier only as a display aid. Flags are computed in the browser from `data.json`. They do not change published numbers, and they do not replace the on-page disclaimer: 页面/API 原样，未校正。数据仅供展示，不替代用户判断，也不构成投资建议。

核心指标页上的异常标记只是展示辅助。浏览器读取 `data.json` 后现算，不改发布的数字，也不替代页眉免责声明。

Rules match anubis-nav. The only place to change thresholds is `ANOMALY_RULES` at the top of `anomaly-rules.js`:

规则与 anubis-nav 相同。要改门槛，只改 `anomaly-rules.js` 顶部的 `ANOMALY_RULES`：

| Key | Default | Meaning |
| --- | --- | --- |
| `dailyAbsPct` | 20 | Flag when the absolute day-over-day change exceeds 20%. Comparison is strict (`>`). |
| `streakRounds` | 3 | Number of consecutive scrape rounds in the second rule. |
| `streakAbsPct` | 10 | Each of those rounds must deviate from its baseline by more than 10% in the same direction. |
| `baselineDays` | 7 | Same time-of-day window, Asia/Shanghai. The current point is not part of the baseline. |
| `slots` | `06:00`, `14:00`, `22:00` | Usual scrape times. A reading maps to the nearest slot within `slotToleranceMinutes` (180). |

基准是 Asia/Shanghai 同一时刻（通常 06:00 / 14:00 / 22:00）近 7 日，当前点不计入基准。日变化绝对值超过 20%，或者连续 3 轮相对各自的同时刻基准同向偏离且每一轮都超过 10%，才标「! 异常」。未获取到和 `null` 不是异常。

This snapshot has no 7-day same-slot series and no 3-round history, so the page does not invent one. The daily rule runs only where a day-over-day figure is already published (RM 24h change, DefiLlama TVL versus the prior day, aggregate bridge 1-day change, Anubis Bridge 1-day change). The streak rule is not applied. 7-day and 30-day changes are not treated as daily changes. Pool depth, 24h pool volume, holder count, official-dashboard TVL, the printed Phalanx TVL, and the dashboard stake ratio have no day-over-day series here. Consensus node count, reward rate, and Ave pair klines are absent from this file (Ave was not refetched this round), so they are not flagged and not filled in.

Optional later input, not part of the publisher schema today: `anomaly_history` may hold `{ "metric_id": [{ "at": "2026-12-01T06:07:00+08:00", "value": 1 }] }`. If that array is missing or too short, the page leaves the metric unmarked. Do not add this key just to backfill numbers.
