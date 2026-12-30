# dsh-a6api-cost

DeepSeekRuntime (DSH) plugin that reports **actual a6api spend**: per chat, today, the current calendar month and all time. It captures model calls through the `llm/stream` waterfall and joins them to the a6api billing log by token identity, so the figures come from real charges (`quota / 500000` USD) rather than a static price table.

## What you get

- **Under the chat** — the current conversation's spend, with the subagent share in parentheses.
- **Left sidebar** — today, the current month by name (e.g. «За декабрь»), and total since statistics began.
- **Plugin settings page** — a6api access token and User ID, breakdowns, and reset. Open **Plugins → Installed → dsh-a6api-cost**.
- **Agent tool `a6_spend`** — spend by day, model and channel.

## Layout

- [`plugin/dsh-a6api-cost/`](plugin/dsh-a6api-cost/) — installable DSH bundle (see its [README](plugin/dsh-a6api-cost/README.md), in Russian).
- [`INSTALL.md`](INSTALL.md) — fresh install instructions.
- [`release-notes.md`](release-notes.md) — changelog (Russian).

## Install

Download a release archive from [Releases](../../releases), unzip it into a permanent folder, then register the folder with the DSH CLI:

```cmd
dsh plugin --profile desktop add <path-to-unzipped-folder>
```

Then restart DSH. Credentials are not shipped: enter your own a6api access token and numeric User ID on the plugin's page in **Plugins → Installed → dsh-a6api-cost**.

## Credentials and privacy

Tokens and User IDs are stored in the DSH host credential store, never in plugin configuration or this repository. The plugin talks only to the configured a6api origin to fetch your billing log and exchange rates; statistics stay local under the DSH home directory.

## License

MIT — see [LICENSE](LICENSE).
