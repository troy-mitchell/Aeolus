"""Drive real terminal modes and interrupt delivery, with no live providers."""
import json
import os
from pathlib import Path
import pty
import select
import subprocess
import sys
import tempfile
import termios
import time

NODE, CLI = sys.argv[1:3]
SECRET = b"sample-private-value"
with tempfile.TemporaryDirectory() as directory:
    base = Path(directory)
    config = base / "config/config.json"
    draft = config.with_name("setup-draft.json")
    state = base / "state"
    env = dict(HOME=directory, PATH=directory, TERM="xterm-256color",
               AEOLUS_HOME=str(state), AEOLUS_CONFIG=str(config))
    def terminal(args, interactions, final):
        master, slave = pty.openpty()
        termios.tcsetwinsize(slave, (40, 160))
        before = termios.tcgetattr(slave)
        child = subprocess.Popen([NODE, CLI, *args], env=env, cwd=base,
                                 stdin=slave, stdout=slave, stderr=slave)
        data = b""
        offset = 0
        try:
            for prompt, response in [*interactions, (final, None)]:
                deadline = time.monotonic() + 12
                marker = prompt.encode()
                while marker not in data[offset:]:
                    if time.monotonic() >= deadline or child.poll() is not None:
                        raise AssertionError((prompt, child.poll(), data[-500:].replace(SECRET, b"*")))
                    if select.select([master], [], [], .1)[0]:
                        data += os.read(master, 65536)
                offset = data.index(marker, offset) + len(marker)
                if response is not None:
                    os.write(master, response if isinstance(response, bytes) else (response + "\r").encode())
            assert child.wait(timeout=6) == 0
            while select.select([master], [], [], 0)[0]:
                data += os.read(master, 65536)
            assert SECRET not in data
            assert termios.tcgetattr(slave)[3] == before[3]
            return data
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=4)
            os.close(slave)
            os.close(master)

    # Nothing installed. Startup prompts, can pause and does not open the daemon.
    terminal([], [("Select [1] > ", ""), ("Recheck", "2")], "Setup paused")
    assert not config.exists() and not state.exists()
    assert draft.stat().st_mode & 0o777 == 0o600
    for name in ("claude", "cargo"):
        command = base / name
        command.write_text("#!/bin/sh\necho fixture-command-" + name + "\n")
        command.chmod(0o700)

    enter_fast = [
        ("Fast provider", ""), ("Endpoint base URL", "http://127.0.0.1:1/v1"),
        ("Fast model ID", "route-model"), ("Endpoint credentials", "2"),
        ("API key (hidden) > ", SECRET + b"\r"),
    ]
    terminal(["setup"], [
        ("Resume saved setup?", ""), ("Default architect", ""),
        ("Model ID (empty", ""), ("Reasoning effort", ""),
        *enter_fast, ("Optional executor", b"\x03"),
    ], "Setup paused")
    assert SECRET not in draft.read_bytes()
    assert not config.exists() and not config.with_name("credentials.env").exists()
    # A secret is always requested again after resuming.
    terminal(["setup"], [
        ("Resume saved setup?", ""), *enter_fast,
        ("Optional executor", ""), ("Enable token-protected Web UI?", ""),
        ("Apply settings", "1"),
    ], "Settings saved")
    assert not draft.exists() and SECRET not in config.read_bytes()
    assert SECRET in config.with_name("credentials.env").read_bytes()
    assert not state.exists()
    data = json.loads(config.read_text())
    assert data["architect"]["enabled"] == ["claude"]
    assert data["models"]["fast"]["model"] == "route-model"
    assert data["web"]["enabled"] is False
    # Do not re-open setup when an existing configuration is usable.
    try:
        terminal(["tui"], [], "fixture-command-cargo")
    finally:
        subprocess.run([NODE, CLI, "daemon", "stop"], env=env, timeout=6, capture_output=True)
    terminal(["setup", "web"], [
        ("Enable token-protected Web UI?", "1"), ("Loopback or Tailscale", ":back"),
        ("Enable token-protected Web UI?", "1"), ("Loopback or Tailscale", ""),
        ("Apply settings", "1"),
    ], "Settings saved")
    assert json.loads(config.read_text())["web"] == {"enabled": True, "listen": "127.0.0.1:8769"}
    terminal(["setup", "language"], [
        ("Select [1] > ", "2"), ("应用设置", "1")
    ], "Settings saved")
    assert json.loads(config.read_text())["ui"]["language"] == "zh-CN"
    print("Setup terminal scenarios passed")
