# The Routed Harness

The Routed Harness is a model router plugin for the Pi coding agent. It decides which model handles each step of an agent run. It is evaluated on SWE-rebench tasks, run through Harbor.

## Pinned versions

| Tool | Version |
| --- | --- |
| Pi (`@mariozechner/pi-coding-agent`) | 0.73.1 |
| Harbor | 0.28.0 |
| Node.js | v22.16.0 |
| Docker | 28.1.1 (build 4eba377) |
| uv | 0.9.28 |

## Setup

```sh
npm install -g @mariozechner/pi-coding-agent@0.73.1
uv tool install harbor==0.28.0
```

- Docker must be running before you start a Harbor run.
- Set your provider API key as an environment variable in your shell. Never commit it. For example:

  ```sh
  export ANTHROPIC_API_KEY=...   # or OPENAI_API_KEY, etc., depending on the provider
  ```

## Repo layout

```
interim/world/        TODO
interim/ADMISSION.md  TODO
interim/SOURCES.md    TODO
PREDICTIONS.md        TODO
POLICY.md             TODO
DESIGN.md             TODO
runs/                 TODO
traces/               TODO
RESULTS.md            TODO
```

## How to run

**Config A = single fixed model, no routing.**

```sh
# TODO: harbor run command for Config A
```
