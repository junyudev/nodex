# nodex-card

Open [Nodex](https://nodex.jyu.app) Insights for your local AI coding agent history. Explore activity, token usage over time, models, and any conversation counts available from ccusage. Share your Skyline or Receipt card by copying the image, saving a PNG, or opening an X post.

Requires Node.js 20 or later.

```sh
npx nodex-card
npx nodex-card --year 2025 --no-cost
npx nodex-card --since 2026-09-01 --until 2026-11-30 --name "Alex"
```

Insights opens on January 1 through today in your system time zone. Use `--year` for an earlier calendar year or `--since` and `--until` for a custom range. Both endpoints are inclusive. The page also offers rolling periods from 7 days to 12 months and an All time view. Any date or source filters in your ccusage configuration still apply.

| Flag                   | What it does                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| `--year <YYYY>`        | Use a calendar year. Previous years end on December 31.                                     |
| `--since <YYYY-MM-DD>` | Start a custom range on this date. The end defaults to today.                               |
| `--until <YYYY-MM-DD>` | End a custom range on this date. On its own, it starts the range on January 1 of that year. |
| `--no-cost`            | Skip API price estimates throughout Insights.                                               |
| `--name <text>`        | Put a name of up to 32 characters on the cards.                                             |
| `--no-open`            | Print the local preview URL so you can open it yourself.                                    |
| `--help`               | Show usage.                                                                                 |
| `--version`            | Show the installed version.                                                                 |

The report uses the [sources supported by ccusage](https://github.com/ccusage/ccusage#supported-sources), including Claude Code, Codex, OpenCode, Amp, pi-agent, GitHub Copilot CLI, and Gemini CLI. Cost is estimated at API list price. Your actual bill may differ.

## Privacy

npm may download the package the first time you run it. Once launched, the CLI runs its pinned ccusage with `--offline` and telemetry disabled. The CLI makes no outbound network requests, and the browser preview serves a single local document with embedded assets. Nothing is uploaded unless you choose to post it.

## 中文

运行 `npx nodex-card`，即可查看本机 AI 编程智能体的活动、用量趋势和模型统计。页面可以切换到中文，也可以切换时间范围，查看包括全部历史在内的用量。天际线和账单卡片可复制为图片、保存为 PNG，或分享到 X。费用按 API 标价估算，可用 `--no-cost` 关闭。使用记录在本机离线读取。
