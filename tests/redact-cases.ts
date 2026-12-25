// Synthetic examples for the shared credential rules. Most follow the tests of
// Hermes Agent, see src/contracts/redact.LICENSE. No example holds a whole
// token in one literal: scanners of a repository cannot tell it from a real one.

// Text of kernel and application work, without and with Markdown code spans.
// Every row has to stay as it is.
export const development = [
  "The driver matches `spacemit,bifurcation-gpios` in the device tree",
  '`pcie@ca400000` stays disabled until `&pcie0` sets `status = "okay"`',
  "Read `#gpio-cells` and `#address-cells = <2>` from the parent",
  "Set `CONFIG_PCIE_SPACEMIT=y` and `CONFIG_SUNRPC_GSS=m`, then rebuild",
  "The register base is `0xd4280000`, offset 0x1c, mask GENMASK(7, 4)",
  "`dev->bus->number` is wrong after `pci_scan_bridge()` returns",
  "Pass `struct pci_dev *pdev` to `int (*probe)(struct pci_dev *dev)`",
  "Include `<linux/gpio.h>` and `<linux/of_device.h>` first",
  "The log is in `/var/log/dmesg`, the console on `/dev/ttyUSB0`",
  "The tree is `~/linux/arch/riscv` and the build is `../out/riscv`",
  "See https://docs.kernel.org/PCI/index.html#probing and www.kernel.org",
  "Run `make -j32 ARCH=riscv CROSS_COMPILE=riscv64-linux-gnu- dtbs_check`",
  "Then `dmesg | grep pcie`, `lspci -vvv -s 01:00.0 2>&1 | tee pci.log`",
  "Bisected to 1da177e4c3f41524e886b7f1b8a0c1fc7321cac2 from v2.6.12",
  "Call `foo(a, b)`, read `irq[0]`, return `Vec<u32>`, test `a && b`",
  'The reply is `{status: 1}`, `{"retries": 3, "ok": true}` or `[]`',
  "`git log --author=somebody --since=2.weeks -S'pci_host_probe' -- drivers/`",
  "`sk_buff_head_init(&queue)` runs before sk_stream_alloc_skb in `net/core`",
  "crypto_alloc_skcipher, key_serial_t, tokenizer.c, auth_domain, passthrough",
  "`if (key == NULL || !dev->token) goto err_put;` and `token = tokens[0];`",
  "KEYBOARD=qwertz, PASSAGE=notsecret, MAX_TOKENS=4096, num_key_value_heads=8",
  "Signed-off-by: A Developer <developer@example.org>",
  "Link: https://lore.kernel.org/r/20260901-pcie-v2-3-abcdef@example.org",
  "Patch 3/7 of `git@example.org:group/project.git`, branch origin/main:next",
  'irq 45: nobody cared (try booting with the "irqpoll" option), CPU: 3 PID: 0',
  "Image `registry.example.org:5000/base/image:24.04-noble` has sha256:1f2e3d",
  "fc-list, sk-learn, hf_hub, npm_config_cache, scikit-learn and task_sk-learn",
  "550e8400-e29b-41d4-a716-446655440000 and 0123456789abcdef0123456789abcdef.png",
  "`export PATH=$HOME/bin:$PATH` and `SSH_AUTH_SOCK=/run/user/1000/keyring/ssh`",
  '`&gpio { gpio-line-names = "", "reset"; };` — `[PATCH v3 2/5]` ✅ 👍',
  "`foo ? bar : baz`, `x ^= 1 << n`, `a[i]->b.c`, `%pOF`, `100% \\n`, `$1`",
  "第 3 步：在 `spacemit,bifurcation-gpios` 里写 `<&gpio 3 0>`，然后重启。",
  '把 `&pcie0` 的 `status` 改成 `"okay"`；日志在 `/var/log/dmesg`，看 `dmesg | grep pcie`。',
  "`struct pci_dev *pdev` 是空指针（见 https://docs.kernel.org/PCI/index.html）。",
  "用 --token 参数传入令牌，用 --password 选项传入密码，不要写在命令里。",
  "令牌：保存在系统里。password：请输入密码，token：见下一节。",
];

// The same shapes that Hermes leaves alone.
export const harmless = [
  "The setting 'API_TOKEN=' is empty.",
  "grep -n 'password=' src/a.ts",
  // Values that name a credential, a place or a setting.
  'IDENTITY_TOKEN="example"',
  "--override-tensor per_layer_token_embd.weight=CPU",
  'runtime.token="local"',
  '{"token": "CPU"}',
  "token: CPU",
  "SSH_AUTH_SOCK=$HOME/.ssh/agent.sock",
  "SSH_AUTH_SOCK=$XDG_RUNTIME_DIR/ssh-agent.$USER.sock",
  "export SSH_AUTH_SOCK=$(gpgconf --list-dirs agent-ssh-socket)",
  "DOCKER_AUTH_CONFIG=/home/u/.docker/MyProject2024Build.d/config.json",
  "MY_KEY_PATH=~/.ssh/id_rsa",
  "MY_API_KEY=os.getenv('OPENAI_API_KEY')",
  "{'API_KEY': \"os.getenv('OPENAI_API_KEY')\"}",
  "redact_secrets: true",
  "api_key: null",
  '"token": "none"',
  'api_key: "<your key>"',
  'api_key: "${API_KEY}"',
  'password: ""',
  "x-api-key: {{ secrets.API_KEY }}",
  "x-api-key: $(cat key.txt)",
  'curl -H "Authorization: Bearer $TOKEN" https://api.example.com',
  'curl -H "Authorization: Bearer $(gh auth token)" https://api.example.com',
  "headers: { Authorization: `Bearer ${$env.SOME_KEY}` }",
  "Send the `Authorization: Bearer` header.",
  "the authorization model is fully open",
  "The bearer of bad news: the deploy failed",
  "The cookie: it was delicious",
  "cookie = getCookie()",
  "GET https://example.com/cb?cookie=abc123&x=1",
  "https://user:${TOKEN}@host/x",
  "The format is https://user:password@host",
  "redis://:<password>@host:6379",
  "postgresql://db/app?user=app&password=${DB_PASSWORD}",
  // Names that only contain a word for a credential.
  "Secretary: JanetExample1234567890",
  "tokenizer: cl100k_base",
  "passwordless=true",
  "{'TOKEN_COUNT': 'public-metadata-value'}",
  '{"password_policy": "strict-min12"}',
  '{"tokenUrl": "https://login.example.com/oauth2/token"}',
  '{"secretary": "Jane Smith"}',
  // Help text, prose and code.
  "Usage: tool [--password PASSWORD] [--token TOKEN]",
  "Use --token to pass a token; the --secret flag is deprecated.",
  "psql --password -h db -U app",
  "docker build --secret id=npmrc,src=.npmrc .",
  "gcloud auth --credentials ~/.config/gcloud/creds.json",
  "docker login ghcr.io; docker run -p 8080:80 nginx",
  "mysql [options] --password db_name",
  "deploy --token=$DEPLOY_TOKEN, wait --token 60, run -p 8080:80",
  '@click.option("--token", "token")',
  'print("a)-token bcd")',
  "I have password=foo and other things",
  "I have password = foo and other things",
  'password = getpass.getpass("Password: ")',
  "self.password = password",
  "auth = a or b",
  'auth_type = "oauth"',
  "password => value",
  "assert cfg.password == other",
  "this.primaryKey = model.idField;",
  "the pwd= flag and host= flag",
  "PWD=/home/app/project",
  "CHECKSUM=sha256:" + "ab12".repeat(16),
  "IMAGE=redis:7-alpine",
  "Server=tcp:db,1433;Initial Catalog=x",
  // Tokens that are too short, or part of a name.
  "glpat-short sk-short sk-abc.def ctx7sk-short SG.short ya29.short AQ.short",
  "my" + "glpat-" + "AbCdEfGhIjKlMnOpQrSt",
  "backup-sk-learn.txt deploy-sk-prod-deployment-01 build_hf_transformers_cache",
  "value = SG.rebound_binding_fields(a)",
  "schema.am_example_identifier_123",
  "pip install tvly-python-client",
  "see https://api.slack.com/messaging/webhooks for setup",
  "https://git@github.com/user/repo.git and https://admin@example.com/x",
  "https://example.com/users/john@doe.com/profile?q=user@example.com",
  '["https://a.com","u:longpassword1@y"]',
  "https://x.example/y?page=2&key_id=Zo4q8vN3kPw2xR7tL&token_count=17",
  "// TODO: user:note@x and //user:note@x",
  "ORG.Mozilla.NetworkManagerConfiguration.Setting.SomeExtremelyLongAttributeValue",
  "ITEM-000042:job-a12345678:q-" + "a".repeat(32),
  "-----BEGIN CERTIFICATE----- and a line -----BEGIN PRIVATE KEY----- alone",
];

const v = "q7Zr4Lm9Xc2Vb5Nw8Kd3Hf6J";
// One example for every known form without a label.
export const tokens = [
  "sk-" + "proj-abc123def456ghi789jkl012",
  "sk-" + "sp-ABCDEFGH1234567890.abcdefgh1234567890_XYZ-0987",
  "ctx7sk-" + "00000000-0000-0000-0000-000000000000",
  "github_pat_" + "I".repeat(20) + "_" + v,
  ...["ghp_", "gho_", "ghu_", "ghs_", "ghr_"].map((p) => p + v),
  ...["pplx-", "fc-", "hf_", "r8_", "npm_", "pypi-", "fal_"].map((p) => p + v),
  ...["dop_v1_", "doo_v1_", "exa_", "gsk_", "syt_", "hsk-"].map((p) => p + v),
  ...["mem0_", "brv_", "ntn_", "retaindb_", "bb_live_"].map((p) => p + v),
  ...["sk_live_", "sk_test_", "rk_live_", "sk_"].map((p) => p + v),
  ...["am_", "am_org_", "tvly-", "tvly-dev-"].map((p) => p + v),
  "tvly-" + "abcd-efghi-" + v,
  ...["glpat-", "gloas-", "gldt-", "glcbt-", "glptt-"].map((p) => p + v),
  ...["glft-", "glimt-", "glagent-", "glsoat-"].map((p) => p + v),
  ...["glffct-", "glwt-", "GR1348941"].map((p) => p + v),
  "glrt-" + "A".repeat(27) + ".01." + "a".repeat(9),
  "glrtr-" + "B".repeat(27) + ".01." + "b".repeat(9),
  "xapp-" + "1-A0123456789-" + v,
  "xoxb-" + "000000000000-" + "a".repeat(14),
  "xoxd-" + "%2FABCDEFghijkl%2FMNOPqrst%2Bwx%3D",
  "AIza" + v + v,
  "GOCSPX-" + "k1fQ7z_P2mX9vLk4n-Rt8wYb1cDf6",
  "ya29." + "a0AfH6SMBq7z_P2mX9vLk4n-Rt8wYb1cDf6gHj3sA0",
  "ya29.c." + "c0ASRK0GaPq7z_P2mX9vLk4n-Rt8wYb1cDf6gHj3sA0",
  "AQ." + "Ab8RN6" + "xY3kQ9zLm2".repeat(5),
  "1//0" + "gLx7z_P2mX9vLk4n-Rt8wYb1cDf6gHj3sA0qWeRtYuIoP",
  "gAAAA" + "Bh" + v,
  "AKIA" + "AB12".repeat(4),
  "SG." + v + ".Ab3dE5gH7jK9mN1pQ3sT5vX7zB9dF1hJ3kL5nP7rT9v",
  "SG." + v,
  "xai-" + v + v,
  ...["fw-", "fw_", "fpk_"].map((p) => p + v + v),
  "glsa_" + v + "_0123abcd",
  "glc_" + "eyJvIjoiMTIzNDU2IiwibiI6InN0YWNrLXRva2VuIiwiayI6IloifQ==",
  "pk-lf-" + "1b2c3d4e-5f60-7182-93a4-b5c6d7e8f901",
  "AGE-SECRET-KEY-1" + "LQOYBF4KMATERIALAAAABBBBCCCCDDDD",
  // Without a prefix: Zhipu, a JSON Web Token and Discord.
  "50aaed1234567890abcdef1234567890" + ".ZpSh99AbCdEfGh12",
  "eyJhbGciOiJIUzI1NiJ9" + ".eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl",
  Buffer.from("412345678901234567").toString("base64") +
    ".GxAbCd.7Zq1rJ8mN0pQ2sT4uV6wX8yA0bC2dE4fGh",
  "mfa." + v + v + v + "x".repeat(12),
];

const pem = (kind: string, body: string) =>
  `-----BEGIN ${kind}-----\n${body}\n-----END ${kind}-----`;
const row = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj";
const base64Key = Buffer.from(
  `-----BEGIN RSA PRIVATE KEY-----\n${row}\n${row}`,
).toString("base64");

// Each row shows the whole text after the mask.
export const labelled: [text: string, shown: string][] = [
  // Assignments.
  ["PASSWORD=hunter2 make run", "PASSWORD=*** make run"],
  ["export OPENAI_KEY=" + v, "export OPENAI_KEY=***"],
  ["SECRET_TOKEN=bailu", "SECRET_TOKEN=***"],
  ["id_token=local", "id_token=***"],
  ["openai_key=xyzzyplugh1234567890abcd ls", "openai_key=*** ls"],
  ['DB_PASSWORD="two words" ./run', 'DB_PASSWORD="***" ./run'],
  ["MYSQL_PWD=s3cretpw", "MYSQL_PWD=***"],
  ["PGPASSWORD=s3cretpw psql -h db", "PGPASSWORD=*** psql -h db"],
  ["password=hunter2", "password=***"],
  [
    "spring.datasource.password=Sup3rS3cret! x",
    "spring.datasource.password=*** x",
  ],
  [
    "AWS_SECRET_ACCESS_KEY=/wJalrXUtnFEMIK7MDENG/bPxRfiCYEXAMPLEKEY",
    "AWS_SECRET_ACCESS_KEY=***",
  ],
  ["API_SECRET=$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ", "API_SECRET=***"],
  ['password = "hunter2"', 'password = "***"'],
  ["db.password = Sup3rS3cret!", "db.password = ***"],
  ["secret = a1b2c3d4e5f6a7b8c9d0e1f2 # prod", "secret = *** # prod"],
  [
    "export SESSION_COOKIE=opaqueSessionValue1234567890",
    "export SESSION_COOKIE=***",
  ],
  ["MY_PROXY_BASIC=user:s3cretpw", "MY_PROXY_BASIC=user:***"],
  // Configuration with a colon.
  ["password: hunter2", "password: ***"],
  ["  5|  secret: '" + v + "'", "  5|  secret: '***'"],
  ["dbpassword: hunter2xyz", "dbpassword: ***"],
  ["clientSecret: abc123def456ghi789jkl", "clientSecret: ***"],
  ["private_key: <p@ss>", "private_key: ***"],
  [
    "one: 1\nauth_token: 9f8e7d6c5b4a39281706f5e4\ntwo: 2",
    "one: 1\nauth_token: ***\ntwo: 2",
  ],
  // JSON, escaped JSON and Python.
  [`{"api_key": "${v}", "model": "m"}`, '{"api_key": "***", "model": "m"}'],
  ['{"DB_PASSWORD": "abc\\\\def", "a": 1}', '{"DB_PASSWORD": "***", "a": 1}'],
  [
    `{\\"API_TOKEN\\": \\"${v}\\", \\"n\\": 1}`,
    '{\\"API_TOKEN\\": \\"***\\", \\"n\\": 1}',
  ],
  ['{"signing_key": "s3cr3t-x"}', '{"signing_key": "***"}'],
  ['{"Authorization": "Digest abc"}', '{"Authorization": "***"}'],
  ["{'webhookSecret': 'opaque-value-1234'}", "{'webhookSecret': '***'}"],
  ["{'API_KEY': b\"it's-1234567890\"}", "{'API_KEY': b\"***\"}"],
  [
    '{"api_key": 918273645546372819, "port": 8080}',
    '{"api_key": ***, "port": 8080}',
  ],
  ['{"password": "cut off here', '{"password": "***'],
  // Command lines.
  [
    "mysql -h db --password=S3cretPassw0rd!x -u me",
    "mysql -h db --password=*** -u me",
  ],
  ["deploy --api-key S3cretPassw0rd!x now", "deploy --api-key *** now"],
  ["kinit --password 'two words 1' bob", "kinit --password '***' bob"],
  ['tool --password "a\\"b c1" -v', 'tool --password "***" -v'],
  ["tool --password 'Abc'\\''def 1' -v", "tool --password '***' -v"],
  ['tool --password "abc cut off 1', 'tool --password "***'],
  // A shell joins what follows a quote, and prose has apostrophes.
  [
    "ssh host 'API_TOKEN='\\''hunter2x'\\'' ./run'",
    "ssh host 'API_TOKEN='\\''***'\\'' ./run'",
  ],
  [
    "ssh host 'tool --password '\\''two words 1'\\'' x'",
    "ssh host 'tool --password '\\''***'\\'' x'",
  ],
  ["ssh host 'API_TOKEN='hunter2x' ./run'", "ssh host 'API_TOKEN='***' ./run'"],
  [
    "It doesn't read API_TOKEN='hunter2x' yet",
    "It doesn't read API_TOKEN='***' yet",
  ],
  [
    "Don't use --password 'two words 1' here",
    "Don't use --password '***' here",
  ],
  ["tool --password correct_horse_battery_staple", "tool --password ***"],
  [
    "docker login -u me -p S3cretPassw0rd!x ghcr.io",
    "docker login -u me -p *** ghcr.io",
  ],
  ["podman login -p 'two words' ghcr.io", "podman login -p '***' ghcr.io"],
  ['["--password", "hunter2Secret9"]', '["--password", "***"]'],
  [
    '["docker", "login", "-u", "me", "-p", "hunter2S"]',
    '["docker", "login", "-u", "me", "-p", "***"]',
  ],
  // Headers.
  ["Authorization: Bearer short1 ok", "Authorization: Bearer *** ok"],
  ["aUtHoRiZaTiOn: opaqueCredential1", "aUtHoRiZaTiOn: ***"],
  [
    `curl -H "Authorization: Basic dXNlcjpwYXNz" https://a.example`,
    'curl -H "Authorization: Basic ***" https://a.example',
  ],
  [
    `curl -H "x-api-key: VERYsecret-1" https://a.example`,
    'curl -H "x-api-key: ***" https://a.example',
  ],
  [
    `curl -H "x-api-key: $(printf ab-cd-ef)" https://a.example`,
    'curl -H "x-api-key: ***" https://a.example',
  ],
  [
    "request with Bearer opaque0123456789abcdef failed",
    "request with Bearer *** failed",
  ],
  [
    "Cookie: a=1; sid=opaque-value; theme=dark\nX-Trace: 1",
    "Cookie: ***\nX-Trace: 1",
  ],
  [
    "curl -b x -H 'Cookie: sid=opaque' https://a.example",
    "curl -b x -H 'Cookie: ***' https://a.example",
  ],
  ["Set-Cookie: opaqueSessionValue1234567890", "Set-Cookie: ***"],
  // Addresses.
  ["https://user:s3cretpw@host.example/path", "https://***@host.example/path"],
  ["https://user:p@ss@host.example/path", "https://***@host.example/path"],
  [
    "git remote set-url origin https://MYPASSWORDISHERE@github.com/a/b.git",
    "git remote set-url origin https://***@github.com/a/b.git",
  ],
  [
    "mount -t cifs //user:FakeSecret9876@host/share /mnt",
    "mount -t cifs //***@host/share /mnt",
  ],
  ["postgres://app:pg/secret@db:5432/prod", "postgres://***@db:5432/prod"],
  ["redis://:S3cretPassw0rd@cache:6379/0", "redis://***@cache:6379/0"],
  [
    "https://x.example/#access_token=FRAG&view=public",
    "https://x.example/#access_token=***&view=public",
  ],
  ["/resume?token=RELATIVE;view=public", "/resume?token=***;view=public"],
  [
    "https://x.example/cb?client%255Fsecret=TWICE&a=1",
    "https://x.example/cb?client%255Fsecret=***&a=1",
  ],
  ["(https://x.example/?q=1&sig=abcdef).", "(https://x.example/?q=1&sig=***)."],
  [
    "get('https://a.example/v1?key=abc123')",
    "get('https://a.example/v1?key=***')",
  ],
  [
    "mysql://db/app?password=Zq7;x9=1&ssl=1",
    "mysql://db/app?password=***&ssl=1",
  ],
  [
    "curl -d 'user=bob&password=foo&n=1' a.example",
    "curl -d 'user=bob&password=***&n=1' a.example",
  ],
  [
    "https://hooks." +
      "slack.com/services/T00000000/B00000000/" +
      "X".repeat(24),
    "https://hooks.slack.com/services/T00000000/B00000000/***",
  ],
  [
    "https://discord.com/api/webhooks/" + "1234567890123456789/" + v,
    "https://discord.com/api/webhooks/1234567890123456789/***",
  ],
  [
    "https://acme.webhook.office.com/webhookb2/" +
      "abc-def@ghi/IncomingWebhook/0123",
    "https://acme.webhook.office.com/webhookb2/***",
  ],
  [
    "bot" + "123456789:ABCDEfghij-KLMNopqrst_UVWXyz12345 ok",
    "bot123456789:*** ok",
  ],
  // Connection strings.
  [
    "Host=db;Username=app;Password=s3cretpw;Database=x",
    "Host=db;Username=app;Password=***;Database=x",
  ],
  [
    "Server=db;UID=app;PWD={Zq7x;LmP2};Database=core",
    "Server=db;UID=app;PWD={***};Database=core",
  ],
  [
    'psql "host=db user=app password=s3cretpw"',
    'psql "host=db user=app password=***"',
  ],
  [
    "Server=db;User Id=sa;Password=it's-1;Database=x",
    "Server=db;User Id=sa;Password=***;Database=x",
  ],
  [
    "AccountName=a;AccountKey=Zq8xR2vT9pL4mN7k==;x=1",
    "AccountName=a;AccountKey=***;x=1",
  ],
  [
    "a,SharedAccessSignature=sv=2020&sig=Zq8xR2vT9pL,b",
    "a,SharedAccessSignature=***,b",
  ],
  // Private keys: whole, cut at either end, on one line and encoded.
  [
    "a\n" + pem("RSA PRIVATE KEY", `${row}\n${row}\nabcd==`) + "\nb",
    "a\n***\nb",
  ],
  ["a " + pem("PRIVATE KEY", row).replaceAll("\n", " ") + " b", "a *** b"],
  [
    '{"k": "' + pem("PRIVATE KEY", row).replaceAll("\n", "\\n") + '"}',
    '{"k": "***"}',
  ],
  [pem("PGP PRIVATE KEY BLOCK", `\n${row}`), "***"],
  [`-----BEGIN OPENSSH PRIVATE KEY-----\n${row}\n${row}\nMIIabc`, "***"],
  [`-----BEGIN PRIVATE KEY----- ${row} then text`, "*** then text"],
  [
    `words\n${row}\nQFBgc=\n-----END PRIVATE KEY-----\nmore`,
    "words\n***\nmore",
  ],
  ["client-key-data " + base64Key, "client-key-data ***"],
  [
    `Private-Lines: 1\n${row}\nPrivate-MAC: x`,
    "Private-Lines: 1\n***\nPrivate-MAC: x",
  ],
];

// Places in which a model or a program can write a token.
export const places: [name: string, write: (token: string) => string][] = [
  ["alone", (t) => t],
  ["in a sentence", (t) => `The key ${t}, was in the log.`],
  ["at the end of a sentence", (t) => `The key was ${t}.`],
  ["in a code span", (t) => `The key \`${t}\` was in the log`],
  ["in bold text", (t) => `The key **${t}** was in the log`],
  ["in a link", (t) => `See [the log](https://a.example/x/${t}) now`],
  ["after a Chinese label", (t) => `密码：${t}，请换掉`],
  ["in a Chinese code span", (t) => `令牌是\`${t}\`。`],
  ["in quotes", (t) => `{"value": "${t}"}`],
  ["in a query", (t) => `https://a.example/x?v=${t}&page=2`],
  ["in a command", (t) => `curl https://a.example -d ${t} | sh`],
];
