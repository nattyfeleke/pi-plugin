"""Harbor agent that runs Pi with the Routed Harness extension loaded.

Use:  harbor run ... --agent harbor_agent.routed_pi:RoutedPi --ak version=0.73.1 \
          --ak router_mode=routed --ak router_engine=rules --ak router_label=best

It is Harbor's own Pi adapter (harbor.agents.installed.pi.Pi, Harbor 0.28.0) plus three
things, all ours:
  1. configure(): uploads extension/ and policy/ into the container at /tmp/routed-harness,
     writes run.json (mode, engine, label, log directory) and copies policy/pi-models.json
     to ~/.pi/agent/models.json (adds Gemini 3.5 Flash Lite and Claude Haiku 5.5, which Pi 0.73.1 predates).
  2. build_cli_flags(): adds `--extension /tmp/routed-harness/extension/index.ts`.
  3. The router's logs go to /logs/agent/router/, which Harbor copies back into the
     trial folder (agent/router/<session>/decisions.jsonl, calls.jsonl, receipt.json).

router_mode=pinned loads the same extension with routing off (kill switch on): the model
you pass with -m serves every call. Calls still pass through the extension's transport layer
(R11: backoff and key rotation on 429/503, never a model change), which records usage,
latency and a receipt. That is how configs A and B are run.
"""

from __future__ import annotations

import json
from pathlib import Path, PurePosixPath
from typing import Literal

from pydantic import Field

import os

import harbor.agents.installed.pi as _harbor_pi
from harbor.agents.installed.pi import Pi, PiOptions

# Set-up only, opt-in: ROUTED_NVM_SCRIPT=1 makes the nvm installer fetch nvm with curl (METHOD=script)
# instead of `git clone`. Added on 12 Dec after the held-out runs' git clones of nvm kept failing over a
# flaky connection (GnuTLS recv error) while curl downloads worked. It changes how Node is installed in
# the container, nothing in Pi or the plugin. Off by default.
if os.environ.get("ROUTED_NVM_SCRIPT") == "1":
    _orig_snippet = _harbor_pi.nvm_node_install_snippet

    def _nvm_snippet_script(*a, **k):
        return _orig_snippet(*a, **k).replace("| env -u NODE_VERSION bash", "| env -u NODE_VERSION METHOD=script bash", 1)

    _harbor_pi.nvm_node_install_snippet = _nvm_snippet_script

REMOTE_DIR = PurePosixPath("/tmp/routed-harness")
REPO_ROOT = Path(__file__).resolve().parent.parent


class RoutedPiOptions(PiOptions):
    router_mode: Literal["routed", "pinned", "probe"] = Field(default="routed", description="routed = plugin decides every call; pinned = observe only (kill switch on); probe = load probes/setmodel-probe.ts instead (requirement 9 test).")
    router_engine: Literal["rules", "logistic"] = Field(default="rules", description="Decision engine (policy stays the same).")
    router_label: str = Field(default="best", description="Config label written into receipts and traces (A, B, best).")


class RoutedPi(Pi):
    options_model = RoutedPiOptions

    async def configure(self, environment) -> None:  # type: ignore[override]
        await super().configure(environment)
        await self.exec_as_root(environment, command=f"rm -rf {REMOTE_DIR} && mkdir -p {REMOTE_DIR}")
        await environment.upload_dir(REPO_ROOT / "extension", str(REMOTE_DIR / "extension"))
        await environment.upload_dir(REPO_ROOT / "policy", str(REMOTE_DIR / "policy"))
        await environment.upload_dir(REPO_ROOT / "probes", str(REMOTE_DIR / "probes"))
        run_cfg = {
            "mode": self.options.router_mode,
            "engine": self.options.router_engine,
            "label": self.options.router_label,
            "log_dir": str(self.environment_logs_dir / "router"),
            "policy_path": str(REMOTE_DIR / "policy" / "policy.json"),
        }
        await self._upload_config_text(
            environment,
            content=json.dumps(run_cfg, indent=2) + "\n",
            remote_path=str(REMOTE_DIR / "run.json"),
            filename="run.json",
        )
        await self.exec_as_root(environment, command=f"chmod -R a+rwX {REMOTE_DIR} && mkdir -p {self.environment_logs_dir}/router && chmod a+rwX {self.environment_logs_dir}/router")
        # Pi 0.73.1's built-in model list predates Gemini 3.5 Flash Lite and Claude Haiku 5.5: add them (and any other
        # model in policy/pi-models.json) through Pi's documented models.json merge.
        await self.exec_as_agent(
            environment,
            command=f"mkdir -p ~/.pi/agent && cp {REMOTE_DIR}/policy/pi-models.json ~/.pi/agent/models.json",
        )

    def build_cli_flags(self) -> str:
        base = super().build_cli_flags()
        if self.options.router_mode == "probe":
            ext = f"--extension {REMOTE_DIR}/probes/setmodel-probe.ts"
        else:
            ext = f"--extension {REMOTE_DIR}/extension/index.ts"
        return f"{base} {ext}" if base else ext
