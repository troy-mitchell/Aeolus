# Aeolus

[English](README.md) · 日本語

**すべてのプロジェクトのコーディングエージェントを 1 つのコンソールで。**

[クイックスタート](docs/guide/getting-started.md) · [設定](docs/guide/configuration.md) · [アーキテクチャ](docs/ARCHITECTURE.md) · [リリース範囲](docs/PLAN.md)

Claude Code、Codex、Antigravity に複数のプロジェクトでの作業を同時に依頼し、すべての返信を 1 か所で追跡できます。Linux 上のローカルデーモンがバックグラウンドで動作し続けるため、クライアントを閉じても作業は中断されません。[ターミナル](docs/guide/terminal.md)、[ブラウザ](docs/guide/web.md)、またはネイティブの [Android アプリ](docs/guide/mobile.md)から利用できます。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/browser-dark.webp">
    <img src="docs/images/browser-light.webp" alt="デスクトップブラウザ上のコンソール。左側にプロジェクト一覧、中央に実行中の 2 つのタスク、右側にアクティビティパネルが表示されている。">
  </picture>
</p>
<p align="center"><sub>デスクトップブラウザ上の画面。プロジェクト一覧、実行中のタスク、およびそのアクティビティを表示</sub></p>

<p align="center">
  <img src="docs/images/android.webp" width="280" alt="実行中の 2 つのタスクを表示した Android アプリのコンソール">
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="docs/images/phone.webp" width="280" alt="スマートフォンのブラウザで開いたプロジェクト会話">
</p>
<p align="center"><sub>左：Android アプリ。右：スマートフォンのブラウザで開いたプロジェクト会話</sub></p>

<p align="center">
  <img src="docs/images/terminal.webp" alt="プロジェクト一覧と同じ実行中タスクを表示したターミナル上のコンソール">
</p>
<p align="center"><sub>同じプロジェクトと実行中タスクを表示したターミナル画面</sub></p>

## Linux へのインストール

以下のコマンドで、ユーザー環境に[最新の安定版リリース](https://github.com/troy-mitchell/Aeolus/releases/latest)をインストールできます。x86_64 または ARM64 向けのパッケージが自動で選択されます。

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh
```

プライベートの Pi エグゼキューターも併せて導入する場合は、代わりに次のコマンドを使用してください。すでに `PATH` 上にある Pi や、その個人プロファイルには一切手を加えません。

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh -s -- --with-pi
```

特定のリリースを選ぶ場合は、バージョン番号を指定します。ARM64 パッケージは v0.1.7 以降で提供されています。ARM64 環境でそれ以前のリリースを利用する場合は、[ソースからビルド](docs/guide/getting-started.md#build-from-source)してください。

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh -s -- --version 0.1.9
```

[インストーラー](install.sh)は、有効バージョンを切り替える前にすべてのアーカイブを検証します。以降のバージョンでは `aeolus update` で更新できます。ただし v0.1.6 の[アップデーター](docs/guide/maintenance.md#update-from-v016)は新しいリリースを読み取れないため、v0.1.6 から更新する際のみ上記の最初のコマンドを一度実行してください。インストーラーは `~/.local/bin` に配置するため、必要に応じて `PATH` に追加してください。パッケージにはデーモン、ターミナルおよびブラウザクライアント、プライベートランタイムが含まれており、システム側の Node.js、glibc、Rust、pnpm は不要です。ダウンロードしたスクリプトを実行する前に、[インストール要件とオフライン検証](docs/guide/maintenance.md#manage-an-installed-build)を確認してください。

1. 対応しているアーキテクト CLI を少なくとも 1 つインストールし、サインインします。
2. `aeolus` を実行します。[セットアップ](docs/guide/setup.md)では、アーキテクトと共有コンソール用の Fast モデルの設定が必須です。互換エンドポイントまたは対応ローカルクライアントを利用でき、両方の役割に同じネイティブクライアントを使うことも可能です。
3. `aeolus doctor` を実行してローカル要件を確認します。プライベート Pi は後から `aeolus install pi` で追加することも、[既存の Pi を選択](docs/guide/delegation.md#use-pi-coding-agent)することもできます。エグゼキューターを設定しない場合でも、アーキテクトが直接作業を行えます。

### ブラウザやスマートフォンから接続する

ブラウザクライアントはパッケージに同梱されており、デフォルトではオフになっています。[`aeolus web enable`](docs/guide/web.md#start-on-loopback) で有効化でき、ほかのデバイスからは Tailscale などのプライベートネットワーク経由で接続します。

Android アプリも同じリスナーを使用します。[デーモンを準備](docs/guide/mobile.md#prepare-the-daemon)したうえで、Android 7.0 以降の arm64 デバイスに[最新リリース](https://github.com/troy-mitchell/Aeolus/releases/latest)の `aeolus-android.apk` をインストールしてください。

> [!NOTE]
> Android アプリはエミュレーター上でのみ動作確認されています。このリポジトリに含まれる iOS 向けコードは**未テスト**であり、iOS パッケージは提供されていません。

## できること

- **1 つのコンソールで複数プロジェクトを並行実行。** 複数のリクエストを並行して送信し、それぞれの返信を文脈に沿って追跡できます。各プロジェクトの会話は、それぞれ固有のディレクトリ、履歴、およびネイティブエージェントセッションを保持します。
- **デバイス間を行き来して作業。** ターミナル、ブラウザ、アプリのいずれでも同じ会話が表示されます。デスクでタスクを開始し、質問への回答をスマートフォンから行うこともできます。
- **コンソールを離れずにプロジェクトを確認。** ブラウザやアプリでは、プロジェクト会話が[コンソールの上に重なって開きます](docs/guide/web.md#look-at-a-project-from-the-console)。内容を読んで返信し、そのまま閉じられます。
- **作業の進行をリアルタイムに追跡。** 実行中のタスクでは、現在のステップ、子エージェント、委任されたジョブを確認できます。新しいメッセージに対して[コンソールが何を行っているか](docs/guide/web.md#watch-the-console-work)も把握できます。
- **会話リストをすっきりと整理。** 会話はそれぞれのプロジェクト配下に整理され、プロジェクトファイルを必要としない会話は [General](docs/guide/configuration.md#conversations-without-a-project) にまとまります。質問や未読の返信は[受信トレイ](docs/guide/terminal.md#work-through-the-inbox)で管理できます。会話は[アーカイブ](docs/guide/web.md#archive-a-conversation)または[削除](docs/guide/web.md#delete-a-conversation)でき、動きのない会話は [30 日後に自動アーカイブ](docs/guide/configuration.md#archive-old-conversations)されます。
- **Vim コマンドで編集。** ターミナルの下書きエディタは、[モーション、テキストオブジェクト、アンドゥ](docs/guide/terminal.md#read-and-reply)に対応しています。
- **1 つのプロジェクト内で並列作業。** 同じディレクトリや Git チェックアウト内で複数のセッションを同時に実行できます。ファイルは共有しつつ会話履歴は個別に管理されるため、編集やコミットを調整して進めることも、[個別のワークツリー](docs/specs/09-workspaces.md)を使用することもできます。
- **必要に応じてタスクを委任。** アーキテクトは自ら作業を進めることも、MCP 経由で[独立したジョブ](docs/guide/delegation.md#delegate-independent-work)を Pi Coding Agent や設定済みのコマンドに委任し、報告をレビューしてから次へ進むこともできます。[エグゼキュータールーティング](docs/guide/executor-routing.md)を使うと、モデル、利用枠、稼働状態、ローカルポリシーに基づいてプラットフォームを選択できます。GitHub Copilot の利用状況、New API のサブスクリプションやウォレット残高を読み取ったり、[ローカルリーダー](docs/guide/executor-routing.md#local-command)を追加したりできます。
- **クォータが尽きても作業を継続。** [優先度ベースのハンドオフ](docs/guide/configuration.md#automatic-quota-handoff)を有効にすると、安全な区切りで別のアーキテクトへ切り替えたり、クォータの回復を待機したりできます。各アーキテクトは、[直近の証跡と検索可能な履歴](docs/specs/11-task-continuity.md#assemble-the-next-request-locally)をもとに自身のセッションを再開します。

Aeolus はシングルユーザーの Linux 環境向けに開発されています。コンソールはプロジェクト宛てのリクエストを Claude Code、Codex CLI、または [Antigravity CLI](docs/guide/configuration.md#antigravity-cli)（`agy`）へルーティングします。新しい作業を始める前に、[Fast モデルと少なくとも 1 つのアーキテクト](docs/guide/configuration.md)を設定してください。[アーキテクトごとにモデルを固定](docs/guide/configuration.md#per-architect-models)したり、[アーキテクト](docs/guide/configuration.md#architect-reasoning-effort)と[エグゼキューター](docs/guide/executor-routing.md#executor-reasoning-effort)の推論エフォートを個別に設定したりできます。`Space u` を押すと、`agy` における Gemini と Claude/GPT の個別プールを含め、[残りのクォータ](docs/guide/cli.md#inspect-architect-quota)を確認できます。インターフェースのデフォルト言語は英語で、[簡体字中国語](docs/guide/configuration.md#interface-language)にも対応しています。

> [!WARNING]
> プロジェクトのアーキテクトは、Claude Code を `bypassPermissions`、Codex CLI を `danger-full-access` かつ承認ポリシー `never`、Antigravity CLI を `--dangerously-skip-permissions` で実行します。いずれも事前確認なしに、あなたのアカウント権限でコマンドを実行したりファイルを変更したりできます。委任されたエグゼキューター、プロジェクトのフック、拡張機能、設定された MCP サーバー、ローカルルーティングスクリプトも同様にアカウント権限で実行されます。[ホームディレクトリをプロジェクトにする場合](docs/guide/profiles.md#claude-code)、Claude Code では個人設定を隔離するために Bubblewrap が必要になることがあります。信頼できる環境で使用し、[信頼境界](docs/ARCHITECTURE.md#trust-boundary)を必ず確認してください。

## ユーザーガイド

| ガイド | 内容 |
| --- | --- |
| [クイックスタート](docs/guide/getting-started.md) | リリース版のインストールまたはソースからのビルドと、最初の会話の開始 |
| [セットアップ](docs/guide/setup.md) | 必須の役割、任意のエグゼキューター、ブラウザアクセスの対話式または JSON による設定 |
| [設定](docs/guide/configuration.md) | モデル、認証情報、ローカルストレージの設定 |
| [エージェントプロファイル](docs/guide/profiles.md) | コンソール用スキルと、プロジェクト共通の指示・スキル・MCP サーバーの分離 |
| [ブラウザ](docs/guide/web.md) | スマートフォンからの接続、記憶済みブラウザの管理、各種環境設定の変更 |
| [モバイルアプリ](docs/guide/mobile.md) | Android アプリのインストールとデーモンへの接続 |
| [ターミナル](docs/guide/terminal.md) | サブジェクトの移動、タブのピン留め、テキストのコピー |
| [コマンドライン](docs/guide/cli.md) | タスクの投入、実行状況の確認、デーモンの管理 |
| [委任](docs/guide/delegation.md) | Pi またはカスタムコマンドの設定と、作業カテゴリの割り当て |
| [エグゼキュータールーティング](docs/guide/executor-routing.md) | 残高の確認と、共有利用枠を持つ複数プラットフォーム間でのモデル選択 |
| [アップデートと復旧](docs/guide/maintenance.md) | バージョン確認、インストール版の更新・ロールバック、中断された作業の復旧 |

## 開発

まずは[コントリビューションガイド](docs/development/contributing.md)と[リポジトリルール](AGENTS.md)を確認してください。確認すべきチェック項目は[テストマトリクス](docs/development/testing.md)から選び、レビュー用コミット列の準備には [Git ワークフロー](docs/development/git-workflow.md)を参照してください。メンテナーによる Android アプリの署名は[モバイルリリース手順](docs/development/mobile-release.md)に記載されています。

システム全体を通したリクエストの流れと各コンポーネント仕様へのリンクは[アーキテクチャ概要](docs/ARCHITECTURE.md)にまとめられています。現在の制限事項については[リリース範囲](docs/PLAN.md)、ローカル検証については[テストガイド](docs/PROBES.md)を参照してください。

## TODO

このリストには未着手の課題のみを記載しています。Aeolus が現在できることについては[ユーザーガイド](#ユーザーガイド)を参照してください。

### ストレージ互換性

- 永続状態を変更する前に、未対応のデータベースを拒否する。
- スキーマリビジョンとは別に、互換性のある最古の[読み取り側と書き込み側](docs/development/compatibility.md#readers-and-writers)を追跡する。
- 無関係なモジュールのアップグレードを強制することなく、各モジュールが独自のストレージリビジョンを管理できるようにする。
- アップグレードおよびサポート対象のダウングレードをまたいで、設定、セッション、下書き、タスク履歴を保持する。
- 破壊的なマイグレーションの前に状態を自動バックアップし、中断後の復旧を検証する。
- リリース間でのアップグレード、サポート対象のダウングレード、安全な拒否動作を CI でテストする。

### 配布

- 別途署名されたチェックサムを提供する。
- システム全体へのインストールに対応する。
- [iOS コード](docs/development/mobile-release.md#ios)をテストする。

### 会話と復旧

- 実行が中断される前に完了していたステップを表示する。
- 完了済みの操作を繰り返さずに未完了の作業を再開できるよう支援する。
- まだ開始されていないターン宛てのメッセージをデーモン側で保持し、送信元デバイスに依存しないようにする。

### モジュール

- モジュールが自身の機能と必要な権限を宣言できるようにする。
- 認可されたモジュールが設定済みの推論モデルを利用できるようにする。

## ライセンス

Aeolus は [GNU Affero General Public License v3.0 only](LICENSE) の下でライセンスされています。
Markdown レンダラーには元の [MIT ライセンス](tui/src/markdown/LICENSE)が適用されます。
認証情報をマスクするルールは Hermes Agent に準拠しており、その [MIT ライセンス](src/contracts/redact.LICENSE)が適用されます。
Android アプリのガラス表現（glass）は同一作者による別アプリに由来しており、詳細はその[通知](app/modules/aeolus-glass/NOTICE)に記載されています。
