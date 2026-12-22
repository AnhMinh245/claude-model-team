# Model team — a Claude Code panel

<p align="center">
  <img src="docs/model-team-pane.png" alt="The Model team pane: lead, context, subagent and token tiles, subagent runs, tokens by model, prompt cache, plan limits, suggestions, agents by model and a recent log" width="380">
  <br>
  <sub>Illustration with sample data, as the pane looks in the desktop app with a dark theme.</sub>
</p>

A side pane for Claude Code that shows which models are working in the current chat and what they cost you:

- **Lead**: the main model, its effort level, and how much of the 5-hour limit the last turn used.
- **Subagents**: each run with its type, model, duration and tokens.
- **Context**: how full the context window is.
- **Tokens by model**: fresh tokens per model, with cache reads counted separately.
- **Cache**: warm or cold, time left, the lead's hit rate, and why the cache last missed.
- **Plan limits**: 5-hour and weekly use, when each resets, and whether you are ahead of an even pace.
- **Suggestions**: up to three next steps, such as `/plan` before a big change, `/compact` when context is high, or a Sonnet subagent to build an approved plan. Each one has a button that fills in the command. You still press Enter yourself.
- **Agents by model**: every agent type you have, grouped by the model it runs on.
- **Recent**: a short log of what just happened.

The pane draws in the terminal, the desktop app and VS Code. Minimized as a widget, it shows only the lead and the number of running subagents.

## Install

At the prompt of a terminal Claude Code session:

```
/plugin install model-team --marketplace AnhMinh245/claude-model-team
```

Answer `y` to add the marketplace, then press Enter to pick the user scope.

From a shell:

```
claude plugin install model-team --marketplace AnhMinh245/claude-model-team
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `AnhMinh245/claude-model-team`, then **Add plugin**. A plugin installed from a terminal at the user scope also loads in the desktop app's Code tab.

## Update

From a shell, then restart Claude Code:

```
claude plugin marketplace update claude-model-team
claude plugin update model-team@claude-model-team
```

To get new versions by themselves, type `/plugin`, open **Marketplaces**, select `claude-model-team` and turn auto-update on. It is off by default for marketplaces like this one.

See [CHANGELOG.md](CHANGELOG.md) for what changed. To hear about new versions, choose **Watch → Custom → Releases** on GitHub.

## Use

In the desktop app and VS Code the pane opens by itself when a session starts. In a terminal it stays closed, and the number of running subagents (`⚡2`) is added to your status line instead. To show or hide the pane:

- type `/model-team`, or
- right-click in the transcript and choose **Model team panel**. This works even while a turn is running.

In the desktop app and VS Code the pane remembers whether you hid it, and new chats follow that choice. In a terminal the choice covers the current chat only.

### Plan-mode nudge

By default the mod adds one short, fixed paragraph to the main model's system prompt. It asks the model to suggest plan mode before a change that spans several files. The text never changes, so the prompt cache keeps working. To turn it off or back on:

- `/model-team nudge off` / `/model-team nudge on`, or
- the **Turn off / Turn on** link at the bottom of the pane, or the right-click menu.

The setting applies to new requests and new chats. Chats that are already open keep their setting until they restart.

## What it reads and stores

- It reads the agent files in `~/.claude/agents` and in the project's `.claude/agents`, only the `name:` and `model:` lines of their front matter.
- It stores three values in the plugin's own store: whether the pane opens by itself, whether the nudge is on, and the model each agent type last ran on.
- It sends nothing anywhere and makes no model calls of its own.

## Develop

Raise `version` in `.claude-plugin/plugin.json` with every release: Claude Code only updates an installed plugin when that number changes.

```
claude plugin validate .
claude plugin test .
```

To run it from a clone without installing:

```
claude --plugin-dir /path/to/claude-model-team
```

Once Claude Code has loaded the mod, it writes the type files under `.claude-plugin/types/` (ignored by git). After that, `npx -y -p typescript tsc -p . --noEmit` type-checks the mod.

## License

MIT
