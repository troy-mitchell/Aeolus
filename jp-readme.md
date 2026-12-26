# Aeolus

[English](README.md) · 日本語

**複数のプロジェクトにまたがるコーディングエージェントを統合管理するための、Linux 向けターミナルおよびブラウザワークスペースです。**

[クイックスタート](docs/guide/getting-started.md) · [設定](docs/guide/configuration.md) · [アーキテクチャ](docs/ARCHITECTURE.md) · [リリース範囲](docs/PLAN.md)

Aeolus は、複数のプロジェクトにまたがる会話を 1 つのコンソールに集約します。あるリポジトリで失敗しているテストの原因調査をエージェントに依頼しながら、別のリポジトリでコードレビューを開始し、入力が必要になったタイミングでそれぞれの会話に戻って対応できます。ローカルのデーモンがバックグラウンドで作業を継続するため、クライアントを閉じても処理は中断されません。オプションの[ブラウザワークスペース](docs/guide/web.md)はデスクトップでもスマートフォンでも利用でき、Android 向けのネイティブ[モバイルアプリ](docs/guide/mobile.md)からも同じ会話にアクセスできます。インターフェースのデフォルト言語は英語で、[簡体字中国語](docs/guide/configuration.md#interface-language)にも対応しています。

> [!NOTE]
> このリポジトリに含まれる iOS 向けコードは**未テスト**です。iOS パッケージは提供されていません。

## 仕組み

- **1 つのコンソールで複数プロジェクトを管理。** 複数のリクエストを並行して送信し、それぞれの返信を文脈に沿って追跡できます。各プロジェクトの会話は、それぞれ固有のディレクトリ、履歴、およびネイティブエージェントセッションを保持します。
- **同時並行での会話。** 同じディレクトリや Git チェックアウト内で複数のセッションを同時に実行できます。ファイルは共有しつつ会話履歴は個別に管理されるため、編集やコミットを調整して進めることも、[個別のワークツリー](docs/specs/09-workspaces.md)を使用することもできます。
- **任意での委任。** アーキテクトは自ら作業を進めることも、MCP 経由で Pi Coding Agent や設定済みのコマンドにタスクを委任し、報告をレビューしてから次へ進むこともできます。[エグゼキュータールーティング](docs/guide/executor-routing.md)を使うと、モデル、利用枠、稼働状態、ローカルポリシーに基づいてプラットフォームを選択できます。GitHub Copilot の利用状況、New API のサブスクリプションやウォレット残高を確認したり、[ローカルリーダー](docs/guide/executor-routing.md#local-command)を追加したりできます。
- **タスクの継続性。** [優先度ベースのハンドオフ](docs/guide/configuration.md#automatic-quota-handoff)を有効にすると、安全な区切りで別のアーキテクトへ切り替えたり、クォータの回復を待機したりできます。各アーキテクトは、[直近の証跡と検索可能な履歴](docs/specs/11-task-continuity.md#assemble-the-next-request-locally)をもとに自身のセッションを再開します。[アーキテクトの推論エフォート](docs/guide/configuration.md#architect-reasoning-effort)と[エグゼキューターの推論エフォート](docs/guide/executor-routing.md#executor-reasoning-effort)は個別に設定できます。
- **永続的な履歴。** 再接続して進捗を確認したり、保留中の質問に回答したり、ネイティブセッションのローテーション後に会話を再開したりできます。

Aeolus はシングルユーザーの Linux 環境向けに開発されています。コンソールはプロジェクト宛てのリクエストを Claude Code、Codex CLI、または [Antigravity CLI](docs/guide/configuration.md#antigravity-cli)（`agy`）へルーティングします。新しい作業を始める前に、[Fast モデルと少なくとも 1 つのアーキテクト](docs/guide/configuration.md)を設定してください。デフォルトのクライアントを変更せずに、[アーキテクトごとにモデルを固定](docs/guide/configuration.md#per-architect-models)することもできます。`Space u` を押すと、`agy` における Gemini と Claude/GPT の個別プールを含め、[残りのクォータ](docs/guide/cli.md#inspect-architect-quota)を確認できます。

> [!WARNING]
> プロジェクトのアーキテクトは、Claude Code を `bypassPermissions`、Codex CLI を `danger-full-access` かつ承認ポリシー `never`、Antigravity CLI を `--dangerously-skip-permissions` で実行します。いずれも事前確認なしに、あなたのアカウント権限でコマンドを実行したりファイルを変更したりできます。委任されたエグゼキューター、プロジェクトのフック、拡張機能、設定された MCP サーバー、ローカルルーティングスクリプトも同様にアカウント権限で実行されます。[ホームディレクトリをプロジェクトにする場合](docs/guide/profiles.md#claude-code)、Claude Code では個人設定を隔離するために Bubblewrap が必要になることがあります。信頼できる環境で使用し、[信頼境界](docs/ARCHITECTURE.md#trust-boundary)を必ず確認してください。

## Linux へのインストール

以下のコマンドで、ユーザー環境に[最新の安定版リリース](https://github.com/troy-mitchell/Aeolus/releases/latest)をインストールできます。x86_64 または ARM64 向けのパッケージが自動で選択されます。

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh
```

プライベートの Pi エグゼキューターも併せて導入する場合は、代わりに次のコマンドを使用してください。すでに `PATH` 上にある Pi や、その個人プロファイルには一切手を加えません。

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh -s -- --with-pi
```

v0.1.6 以降の特定バージョンを選ぶ場合は、バージョン番号を指定します。v0.1.6 で提供されているパッケージは x86_64 のみです。ARM64 環境ではより新しいリリースを使用するか、[ソースからビルド](docs/guide/getting-started.md#build-from-source)してください。

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh -s -- --version 0.1.6
```

[インストーラー](install.sh)は、有効バージョンを切り替える前にすべてのアーカイブを検証します。以降のバージョンでは `aeolus update` で更新できます。ただし v0.1.6 の[アップデーター](docs/guide/maintenance.md#update-from-v016)は新しいリリースを読み取れないため、v0.1.6 から更新する際のみ上記のインストールコマンドを一度実行してください。インストーラーは `~/.local/bin` に配置するため、必要に応じて `PATH` に追加してください。パッケージにはデーモン、TUI、Web UI、およびプライベートランタイムが含まれており、システム側の Node.js、glibc、Rust、pnpm は不要です。ダウンロードしたスクリプトを実行する前に、[インストール要件とオフライン検証](docs/guide/maintenance.md#manage-an-installed-build)を確認してください。

1. 対応しているアーキテクト CLI を少なくとも 1 つインストールし、サインインします。
2. `aeolus` を実行します。[セットアップ](docs/guide/setup.md)では、アーキテクトと共有コンソール用の Fast モデルの設定が必須です。互換エンドポイントまたは対応ローカルクライアントを利用でき、両方の役割に同じネイティブクライアントを使うことも可能です。
3. `aeolus doctor` を実行してローカル要件を確認します。プライベート Pi は後から `aeolus install pi` で追加することも、[既存の Pi を選択](docs/guide/delegation.md#use-pi-coding-agent)することもできます。エグゼキューターを設定しない場合でも、アーキテクトが直接作業を行えます。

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

### ストレージ互換性

- [ ] 永続状態を変更する前に、未対応のデータベースを拒否する。
- [ ] スキーマリビジョンとは別に、互換性のある最古の[読み取り側と書き込み側](docs/development/compatibility.md#readers-and-writers)を追跡する。
- [ ] 無関係なモジュールのアップグレードを強制することなく、各モジュールが独自のストレージリビジョンを管理できるようにする。
- [ ] アップグレードおよびサポート対象のダウングレードをまたいで、設定、セッション、下書き、タスク履歴を保持する。
- [ ] 破壊的なマイグレーションの前に状態を自動バックアップし、中断後の復旧を検証する。
- [ ] リリース間でのアップグレード、サポート対象のダウングレード、安全な拒否動作を CI でテストする。

### ビルドと配布

- [x] CLI、デーモン、ワーカー、ターミナル、ブラウザ向けの [Linux x86_64 および ARM64 パッケージ](docs/development/distribution.md)をビルド・テストする。
- [x] プライベートの Node.js ランタイムを同梱し、別パッケージとして Pi を提供する。
- [x] ユーザー単位のビルドをインストール、更新、ロールバック、アンインストールできるようにする。
- [x] 検証済みの安定版リリースに、テスト済みパッケージとチェックサムを添付する。
- [ ] 別途署名されたチェックサムを提供する。
- [ ] システム全体へのインストールに対応する。

### セッションと復旧

- [ ] 実行が中断される前に完了していたステップを表示する。
- [ ] 完了済みの操作を繰り返さずに未完了の作業を再開できるよう支援する。
- [x] 再起動後にコンソールおよびプロジェクト会話の未送信下書きを復元する。

### 会話

- [x] アーキテクトと直接やり取りした会話を含め、プロジェクトをまたいで過去の[サブジェクトトピック](docs/specs/13-subject-retrieval.md)を検索する。
- [x] [受信トレイ](docs/guide/terminal.md#work-through-the-inbox)で個別の返信や保留中の判断を追跡する。
- [x] コンソールまたはプロジェクトアーキテクトからの[質問に回答](docs/guide/terminal.md#answer-a-question)する。
- [x] 会話内容または手動ラベルから[会話に名前を付ける](docs/guide/terminal.md#name-a-conversation)。
- [x] ネイティブ履歴の削除については別途確認を行ったうえで、[会話を削除](docs/guide/terminal.md#delete-a-conversation)する。
- [x] 履歴を失うことなくサブジェクトを[切り離し・復元](docs/guide/terminal.md#detach-and-restore)する。
- [x] 元のクライアントが終了した際に、保存済みまたは更新後のリクエストで[ローカルセッションを再開](docs/guide/terminal.md#adopt-a-local-session)する。
- [x] ジョブの実行中を含め、特定の会話のみで[委任をオフにする](docs/guide/delegation.md#turn-delegation-off-for-one-conversation)。
- [x] [ブラウザ上](docs/guide/web.md#configure-a-conversation)でも会話ごとの委任スイッチを提供する。
- [x] サブジェクト一覧、受信トレイ、または空の下書きから[実行を停止](docs/guide/terminal.md#stop-a-run)する。
- [x] [会話を設定](docs/guide/terminal.md#configure-a-conversation)し、同じディレクトリ内で[別の会話を開始](docs/guide/terminal.md#start-another-conversation-in-the-same-directory)する。

### モバイルアプリ

- [x] [ネイティブ Android アプリ](docs/guide/mobile.md)からコンソールを閲覧し、メッセージを送信する。
- [x] テストブランチおよび安定版リリース向けに[署名済み Android パッケージ](docs/development/mobile-release.md)をビルドする。
- [x] [プロジェクト会話、アクティビティ、受信トレイ、設定](docs/guide/mobile.md#find-your-way)を開く。
- [x] アプリ内で[稼働中の接続先を変更](docs/guide/mobile.md#change-the-connection)する。
- [x] アプリを閉じても[未送信・未確認のメッセージ](docs/guide/mobile.md#use-the-console)を保持する。
- [x] アプリとブラウザを[共通のコンポーネントセット](docs/specs/17-native-client.md)で描画する。
- [ ] [iOS コード](docs/development/mobile-release.md#ios)をテストする。

### アーキテクト対応

- [x] Claude Code と並んで Codex CLI をサポートする。
- [x] デフォルトを変更しても、既存のサブジェクトは元のアーキテクトを維持する。
- [x] `Space u` で[アーキテクトのクォータ](docs/guide/cli.md#inspect-architect-quota)を確認する。
- [x] クォータ枯渇が確認された後の[自動ハンドオフ](docs/guide/configuration.md#automatic-quota-handoff)に対応する。
- [x] 各アーキテクト自身のセッションを、[見逃した進捗のみ](docs/specs/11-task-continuity.md#four-stages-of-one-task)を補って再開する。
- [x] 安全な区切りで優先度の高いアーキテクトへ復帰し、すべてが枯渇している場合はクォータ回復を待機する。

### 実行監視

詳細は[監視コントラクト](docs/specs/15-execution-supervision.md)を参照してください。

- [x] 出力内容そのものを露出せずに、エグゼキューターの活動状況を制限付きで報告する。
- [x] 暗黙の 15 分制限を廃止し、アーキテクトが延期できる非アクティブチェックに置き換える。
- [x] 書き込み権限を与えずに、アーキテクトが活動のないエグゼキューターの状態を調査できるようにする。
- [x] 中断された作業をアーキテクトへ戻し、レビューと継続判断を行わせる。
- [x] 割り当てと報告を、[必要に応じて詳細を展開できるステータスカード](docs/guide/terminal.md#inspect-a-delegated-task)に折りたたむ。
- [x] 判断が必要な項目と未読の返信を分離し、[個別のリマインダーを無視](docs/guide/terminal.md#work-through-the-inbox)できるようにする。

### 並列委任

- [x] 安全な場合には、[独立したジョブ](docs/guide/delegation.md#delegate-independent-work)を個別の Git ワークツリー上で実行する。
- [x] 失敗した変更や未完了の変更をレビュー用に保持する。
- [x] 依存関係のある作業は[レビュー済みの統合](docs/specs/09-workspaces.md#parallel-development)を条件とし、統合後の変更を検証する。

### モジュール

- [x] 共通の[モジュールコントラクト](docs/specs/04-module-system.md)を通じてネイティブアーキテクトのアダプターを読み込む。
- [x] [組み込みサービス](docs/guide/configuration.md#enable-built-in-modules)を個別に設定できるようにする。
- [x] 別途 API エンドポイントを用意せずに[ネイティブのコンソールモデルプロバイダー](docs/specs/10-model-providers.md)に対応する。
- [ ] モジュールが自身の機能と必要な権限を宣言できるようにする。
- [ ] 認可されたモジュールが設定済みの推論モデルを利用できるようにする。

## ライセンス

Aeolus は [GNU Affero General Public License v3.0 only](LICENSE) の下でライセンスされています。
Markdown レンダラーには元の [MIT ライセンス](tui/src/markdown/LICENSE)が適用されます。
