"""Real pane navigation and session discovery. Build the debug binary first."""
import json
import os
from pathlib import Path
import pty
import re
import select
import shlex
import shutil
import subprocess
import sys
import tempfile
import termios
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]
BIN = ROOT / "tui/target/debug/aeolus-tui"


def test_handoff():
    with tempfile.TemporaryDirectory(prefix="aeolus-nav-", dir="/tmp") as tmp:
        env = dict(HOME=tmp, PATH=os.environ["PATH"], TERM="xterm-256color",
                   SHELL="/bin/sh", LC_ALL="C.UTF-8", AEOLUS_HOME=tmp,
                   AEOLUS_SOCKET=tmp + "/offline.sock")
        tmux = ["tmux", "-S", tmp + "/tmux.sock"]

        def run(*args):
            return subprocess.check_output(tmux + list(args), env=env, text=True).strip()

        master, slave = pty.openpty()
        termios.tcsetwinsize(slave, (30, 200))
        center = run("-f", "/dev/null", "new-session", "-d", "-P", "-F", "#{pane_id}",
                     "-x", "200", "-y", "30", shlex.quote(str(BIN)))
        client = None
        try:
            def split(side):
                return run("split-window", "-d", "-h", *side, "-l", "30", "-P",
                           "-F", "#{pane_id}", "-t", center, "sleep 60")

            left = split(["-b"])
            right = split([])
            # Simulate a navigator that forwards both keys to Aeolus.
            for key in ("C-h", "C-l"):
                run("bind-key", "-n", key, "send-keys", key)
            client = subprocess.Popen(tmux + ["attach-session"], env=env,
                                      stdin=slave, stdout=slave, stderr=slave)

            def check(keys, target, label):
                os.write(master, keys)
                deadline = time.monotonic() + 4
                while time.monotonic() < deadline:
                    if select.select([master], [], [], 0.03)[0]:
                        os.read(master, 65536)
                    active = run("display-message", "-p", "#{pane_id}")
                    status = (run("capture-pane", "-p", "-t", center).splitlines() or [""])[-1]
                    if active == target and label in status and run("list-clients"):
                        return
                raise AssertionError((keys, target, label, active, status))

            check(b"", center, "NORMAL  Draft")
            check(b"\x08", left, "Draft")
            run("select-pane", "-t", center)
            check(b" e\x08", center, "Subjects")
            check(b"\x08", left, "Subjects")
            run("select-pane", "-t", center)
            check(b"\x0c", center, "Reader")
            check(b"\x0c", right, "Reader")
            run("select-pane", "-t", center)
            check(b" f\x0c", center, "Activity")
            check(b"\x0c", right, "Activity")
            run("select-pane", "-t", center)
            check(b"\x08", center, "Reader")
            check(b" e\x08", left, "Reader")
            run("select-pane", "-t", center)
            check(b" f\x0c", right, "Reader")
        finally:
            run("kill-server")
            if client:
                client.kill()
                client.wait(timeout=5)
            os.close(slave)
            os.close(master)


def test_open_session(mode="manual"):
    # A real terminal and pane with a scripted client and loopback router.
    node = shutil.which("node")
    with tempfile.TemporaryDirectory(prefix="aeolus-discover-", dir="/tmp") as tmp:
        home = Path(tmp)
        project = home / "sample_project"
        project.mkdir()
        config = home / ".config/aeolus/config.json"
        config.parent.mkdir(parents=True)
        socket = tmp + "/tmux.sock"
        env = dict(HOME=tmp, PATH=tmp, SHELL="/bin/sh", LC_ALL="C.UTF-8",
                   TERM="xterm-256color", AEOLUS_HOME=tmp + "/state",
                   AEOLUS_SOCKET=tmp + "/state/aeolusd.sock",
                   AEOLUS_CONFIG=str(config))
        (home / "tmux").symlink_to(shutil.which("tmux"))

        def run(*args):
            return subprocess.check_output(["tmux", "-S", socket, *args], env=env,
                                           timeout=5, text=True).strip()

        native = str(uuid.uuid4())
        history = home / ".claude/projects" / re.sub(r"[^a-zA-Z0-9]", "-", str(project))
        history.mkdir(parents=True)
        transcript = history / (native + ".jsonl")
        transcript.write_text(json.dumps(dict(
            sessionId=native, cwd=str(project), type="user",
            message=dict(role="user", content="Earlier task"))))
        listing = home / "agents.json"
        stub = home / "claude"
        calls = home / "calls"
        stub.write_text(f"""#!{sys.executable}
import json, sys
if sys.argv[1] == 'agents':
    assert sys.argv[1:] == ['agents','--json','--cwd',{str(project)!r}]
    print(open({str(listing)!r}).read())
else:
    msg = json.loads(sys.stdin.readline())
    with open({str(calls)!r}, 'a') as output:
        print(json.dumps([sys.argv, msg]), file=output)
    uid = msg["uuid"]
    print(json.dumps(dict(type="result", result="Details checked", user_message_uuids=[uid])))
    print(json.dumps(dict(type="command_lifecycle", state="completed", command_uuid=uid)))
""")
        stub.chmod(0o700)
        pid = run("-f", "/dev/null", "new-session", "-d", "-s", "sample",
                  "-c", str(project), "-x", "100", "-y", "32", "-P", "-F",
                  "#{pane_pid}", "exec /bin/sleep 90")
        router = daemon = None
        try:
            listing.write_text(json.dumps([dict(sessionId=native, pid=int(pid), cwd=str(project),
                                                kind="interactive", name="Sample task", status="busy")]))
            router = subprocess.Popen([node, ROOT / "tests/router-fixture.ts"],
                                      env=env, stdout=subprocess.PIPE)
            config.write_text(json.dumps(dict(
                models=json.loads(router.stdout.readline()), modules={"quota": {"enabled": False}},
                architect={"adapter": "claude", "enabled": ["claude"]})))
            daemon = subprocess.Popen([node, ROOT / "src/daemon.ts"],
                                      env={**env, "TMUX": socket + ",0,0"})
            ui = run("new-window", "-P", "-F", "#{pane_id}", "exec " + shlex.quote(str(BIN)))

            def expect(*parts):
                deadline = time.monotonic() + 12
                while time.monotonic() < deadline:
                    text = run("capture-pane", "-p", "-t", ui)
                    if all(part in text for part in parts):
                        return
                    time.sleep(0.05)
                raise AssertionError((parts, text))

            expect("Press i to type", "●")
            def send(text):
                run("send-keys", "-t", ui, "-l", "i" + text)
                run("send-keys", "-t", ui, "Enter")

            lookup = "Find a Claude session in " + str(project)
            send(lookup)
            expect("Adopt this session?", "Busy", "sample:0.0", native)
            if mode == "mixed":
                send(lookup)
                expect("selected in Space n", "Close the other client first")
                request = "How far along is the import?"
                reply = request + " The other client has closed."
            elif mode == "saved":
                request = "Yes, that one. Check why the details do not expand."
                send(request)
                expect("Your request is saved", "sample:0.0", "Tell me when")
                reply = "I have closed the other terminal."
            else:
                run("send-keys", "-t", ui, "Space", "n", "Enter")
                expect("Y approve", "Busy", "sample:0.0", native)
            assert not calls.exists()
            run("kill-window", "-t", "sample:0")
            with transcript.open("a") as stream:
                stream.write("\n" + json.dumps(dict(
                    type="custom-title", sessionId=native, customTitle="Final title")))
            listing.write_text("[]")
            if mode != "manual":
                send(reply)
                expect("Details checked", "Request · " + request)
                [line] = calls.read_text().splitlines()
                args, msg = json.loads(line)
                assert args[args.index("--resume") + 1] == native
                assert msg["message"]["content"] == request
                return
            run("send-keys", "-t", ui, "Y")
            expect("Session changed", "Final title")
            run("send-keys", "-t", ui, "Space", "n", "Enter")
            expect("Y approve", "Final title", native)
            run("send-keys", "-t", ui, "Y")
            expect("Adopted", "Final title")
            send(lookup)
            expect("Already managed", "Final title", "Ctrl+K then Enter")
            run("send-keys", "-t", ui, "C-k", "Enter")
            expect("Earlier task", "To Final title")
            assert not calls.exists()
        finally:
            run("kill-server")
            for process in (daemon, router):
                if process and process.poll() is None:
                    process.terminate()
                    process.wait(timeout=5)


if __name__ == "__main__":
    test_handoff()
    test_open_session()
    test_open_session("saved")
    test_open_session("mixed")
