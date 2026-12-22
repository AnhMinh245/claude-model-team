# Changelog

## 0.3.0 (2026-12-22)

- Removed the Advisor tile, its log lines and the `/advisor opus` suggestion. Claude Code [turns the advisor off](https://code.claude.com/docs/en/advisor) for subscriptions on January 5, 2027.
- In a terminal, the pane no longer opens by itself. The number of running subagents (`⚡2`) is added to the status line instead, and `/model-team` shows or hides the pane for the current chat only. The desktop app and VS Code work as before.
- The top of the pane is now a two-by-two grid: Lead, Context, Subagents and Tokens.
- The split of tokens by model has its own card, drawn only when a chat has used more than one model.

## 0.2.0

- First public version.
