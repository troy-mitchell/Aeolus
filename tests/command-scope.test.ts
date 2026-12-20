import { test } from "node:test";
import assert from "node:assert/strict";
import {
  commandPolicy,
  guardCommand,
} from "../src/modules/executors/pi/commands.ts";
import { mkdtempSync, symlinkSync, rmSync } from "node:fs";
import { searchScope } from "../src/modules/supervision/search.ts";

test("search preflight catches remote root walks, absolute virtual trees and local aliases", (t) => {
  const dir = mkdtempSync("/tmp/scope-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync("/proc", dir + "/alias");
  for (const command of [
    "ssh host 'cd /var/tmp/project/src && f=./example; sed -n 4p $f; grep -rn \"pattern\" ./src ../../../../ 2>/dev/null | head'",
    "ssh host 'cd /tmp/job; rg text ../..'",
    "find / -name example",
    "rg x /sys/kernel",
    "grep --recursive string /proc/1",
    "find /dev",
    "rg x alias",
    "cd / && find .",
    "rg x /tmp/../proc",
  ])
    assert.ok(
      guardCommand({ toolName: "bash", input: { command } }, dir)?.block,
      command,
    );
  for (const command of [
    "git grep token",
    "grep text /proc/cpuinfo",
    "find ./src",
    "echo 'rg /proc'",
    "rg value ./lib",
    "ssh host 'cd /srv/project && grep -r x ./src'",
    "cat /proc/self/status",
  ])
    assert.equal(commandPolicy(command, dir).blocked, false, command);
  assert.equal(searchScope(process.pid, "wrong-birth"), undefined);
});
test("native Bash owns per-call deadlines including nested verification calls", () => {
  for (const [command, timeout, expected] of [
    ["rg x .", undefined, 120],
    ["ssh host 'grep -rn x .'", 800, 120],
    ["make all", undefined, 1800],
    ["echo ok", undefined, 900],
    ["ctest", 7201, 7200],
    ["rg x .", 3, 3],
  ] as const) {
    const input = { command, timeout };
    assert.equal(guardCommand({ toolName: "bash", input }), undefined);
    assert.equal(input.timeout, expected);
  }
  assert.equal(
    guardCommand({ toolName: "read", input: { command: "find /" } }),
    undefined,
  );
});

test("SSH regex alternatives keep the trailing traversal in the same search", () => {
  const prefix = String.raw`ssh -F /tmp/config build 'cd /var/tmp/test/src && f=./file; sed -n 1,2p $f; grep -rn "bool init\b\|init(" ./src `;
  const suffix =
    " 2>/dev/null | grep -v file | head -3; find . -name source | head'";
  for (const target of ["../../../../", "/proc", "/sys", "/dev"]) {
    const command = prefix + target + suffix;
    assert(
      guardCommand({ toolName: "bash", input: { command } })?.block,
      command,
    );
  }
  assert(!commandPolicy(prefix + "./src" + suffix).blocked);
  assert(commandPolicy("ssh -p 22 host 'bash -lc \"rg x /proc\"'").blocked);
  assert(commandPolicy("grep -r 'a|b' /").blocked);
  assert(commandPolicy("rg a\\|b /sys").blocked);
  assert(!commandPolicy("printf '%s' 'docs; find /'").blocked);
  assert(!commandPolicy("rg 'foo|bar' ./src 2> /dev/null").blocked);
});

test("a parent-only search root stays bounded without a remote cwd or trailing slash", () => {
  for (const command of [
    "rg -n token ..",
    "ssh build 'rg token ../..'",
    "ssh build 'grep -rE \"report|receipt\" ./lib ../'",
    "find ./../.. -name result",
    "rg --files ../*",
    "rg -- -literal ..",
    "rg --files ../**/*",
    "rg -e pattern -- ..",
    "grep -r --regexp=pattern ../..",
    "rg 'test' ./sub/../../",
  ])
    assert(
      guardCommand({ toolName: "bash", input: { command } })?.block,
      command,
    );
  for (const command of [
    "rg '..' ./src",
    "grep -r -e '..' ./src",
    "rg token ../lib/src",
    "rg -g '*.ts' '..' ./src",
    "rg -n --glob '*.c' '..' ./src",
    "ssh build 'rg \"pattern|other\" ../include'",
    "find ../suite -name test",
  ])
    assert(!commandPolicy(command).blocked, command);
});

test("do not detach verification jobs or wait on unowned file markers", () => {
  for (const command of [
    "ssh build 'cd repo && md5sum src > missing/md5 && (setsid nohup build/test > /tmp/log 2>&1 &); echo launched'",
    "ssh build 'cd repo && bash build/b1c-wait.sh run 1500 5'",
    "for i in $(seq 1 240); do [ -f build/task.done ] && break; sleep 5; done",
    "ssh build 'until test -f ok.rc; do sleep 8; done'",
    "ssh build 'nohup ./test & echo launched'",
    "make & echo launched",
    "ssh build 'cd missing && make; echo finished'",
    "test -r config && run; touch result.done",
  ])
    assert.match(
      guardCommand({ toolName: "bash", input: { command } })?.reason ?? "",
      /aeolus_check/,
      command,
    );
  for (const command of [
    "echo 'nohup example &'",
    "sleep 5",
    "make && ctest",
    "make >output 2>&1",
    "echo hello &>output",
    "make & wait $!",
    "cat task.done",
    "bash wait-for-server.sh",
    "grep 'sleep' docs/jobs",
  ]) {
    assert.equal(
      guardCommand({ toolName: "bash", input: { command } }),
      undefined,
      command,
    );
  }
});

test("literal file input keeps C addresses and command examples out of preflight", () => {
  const body =
    "inspect(&source, &target);\n// Don't execute these examples:\nfind /\nmake && run; echo done\nwest twister --version";
  for (const command of [
    "cd work; S=$TMPDIR; cat > $S/probe.c <<'END'\n" +
      body +
      "\nEND\ncc probe.c",
    'cat <<-"DATA" >> "$dir/input file"\n' + body + "\n\tDATA",
    "ssh build 'cat <<\"TEXT\" >note\nexample & other\nTEXT\nwc -l note'",
  ]) {
    const input = { command, timeout: undefined as number | undefined };
    assert.equal(guardCommand({ toolName: "bash", input }), undefined, command);
    assert.equal(input.timeout, 900);
    assert.equal(input.command, command);
  }
});

test("a literal document does not hide executable shell input", () => {
  const file = "cat > source <<'END'\n// don't swallow the next command\nEND\n";
  for (const command of [
    file + "setsid nohup ./job >log 2>&1 & echo launched",
    "cat > note <<'END'\nexample $((x & 1))\nEND\nmake & echo launched",
    "printf '%s' $((x & 1)); make & echo launched",
    file + "find /",
    file + "west twister --version",
    "make & " + file,
    "bash <<'END'\nmake &\nEND",
    "ssh build <<'END'\nfind /\nEND",
    "cat <<'END' | sh\nmake &\nEND",
    "sh <<'RUN'; cat > log <<'END'\nmake &\nRUN\nexample\nEND",
    "cat > file <<END\n$(make &)\nEND",
    "cat > file <<'END'\nmake &\nEND extra",
    "cat > file <<'END'; make &\nexample\nEND",
  ])
    assert(
      guardCommand({ toolName: "bash", input: { command } })?.block,
      command,
    );
  assert(commandPolicy(file + "rg example ./src").search);
  assert(commandPolicy(file + "make test").build);
  assert(!commandPolicy(file + "printf '%s' $((x & 1))").unmanaged);
});

test("a version probe cannot start an unbounded Twister run through west", () => {
  for (const command of [
    "west twister --version",
    "west -v twister -V 2>&1 | tail -1",
    "west --zephyr-base ./platform twister --version",
    "env LANG=C /opt/venv/bin/west twister --version",
    "python3 -m west twister --version",
    "ssh build 'cd repo; . .venv/bin/activate; west --version; west twister --version 2>&1 | tail -1'",
    "ssh build \"bash -lc 'west twister --version'\"",
  ]) {
    const refusal = guardCommand({ toolName: "bash", input: { command } });
    assert(refusal?.block, command);
    assert.match(refusal.reason, /west --version/);
    assert.match(refusal.reason, /west twister --help/);
  }
  for (const command of [
    "west --version",
    "west -V",
    "west help twister",
    "west twister --help",
    "west twister -v -T tests/unit -p native_sim",
    "west twister -T tests/unit && cmake --version",
    "ssh build 'west twister -p demo -T tests/unit'",
    "west other --version",
    "printf '%s' 'west twister --version'",
    "echo west twister --version",
    "python3 -c 'print(\"west twister --version\")'",
    "git grep -e 'west twister --version' docs",
  ])
    assert.equal(
      guardCommand({ toolName: "bash", input: { command } }),
      undefined,
      command,
    );
});
