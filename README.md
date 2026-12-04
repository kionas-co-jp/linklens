# LinkLens for Zabbix

**日本語** | [English](README.en.md)

[![Tests](https://github.com/kionas-co-jp/linklens/actions/workflows/tests.yml/badge.svg)](https://github.com/kionas-co-jp/linklens/actions/workflows/tests.yml)

ZabbixがSNMPで集めたポートとLLDP / CDPの情報から、**機器の外観図、ネットワーク図、ポート管理表** を自動で作るZabbix拡張です。
Zabbix 7.0 以降に、テンプレートとフロントエンドのモジュールを入れるだけで使えます。

> これは **無料版** です。Zabbixマップの生成、ダッシュボードウィジェット、配線変更の監査などは有料の **LinkLens Pro** の機能です(「[LinkLens Pro](#linklens-pro)」を参照)。

| 機器外観図 | マップ |
|---|---|
| ![機器外観図](docs/screenshot_face_free.png) | ![マップ](docs/screenshot_map_view_free.png) |

## できること

- **機器外観図**: ポートの状態と使用率を色で表示します。ポートをクリックすると、対向機器、VLAN、通信量、エラーが表示されます。
- **マップ**: LLDP / CDPからネットワーク図を自動で描き、Zabbixの障害と使用率を重ねて表示します。
  機器や線を追加して自由に編集し、名前を付けて共有できます。
  - **VLAN表示**: VLANを1つ選ぶと、そのVLANが通る機器と線だけを表示します。線の両端でVLANの設定が食い違っている箇所
    (トランクで通すVLANの設定漏れ、ネイティブVLANの違いなど)は、オレンジの破線で示します。
  - **L3表示**: ルーター・L3スイッチのIPアドレスから、サブネットとそのつながりを描きます。
- **ポート管理表**: 全ポートを1つの表で検索し、CSVに出力できます。
- **配線変更の検知**: ポートの対向機器が変わると、Zabbixでトリガー「LLDP neighbor changed」の障害が発生します。
- **LLDPを送らない機器**(PC、プリンターなど)も、スイッチのMACアドレス表から推定して表示できます。

## 画面

| ポート管理表 | マップの編集 |
|---|---|
| ![ポート管理表](docs/screenshot_list_free.png) | ![マップの編集](docs/screenshot_map_edit_free.png) |
| **VLAN表示**(VLAN 40 が通る機器と線。オレンジの破線は設定の食い違い) | **L3表示**(サブネットとルーター) |
| ![VLAN表示](docs/screenshot_vlan_free.png) | ![L3表示](docs/screenshot_l3_free.png) |

## Dockerで試す

導入する前に、Dockerのデモ環境で実際の画面を操作して試せます。疑似スイッチとZabbixが起動し、Zabbixの設定も自動で行われます。

必要なもの: Docker Desktop(Windows / Mac)、または Docker Engine と Compose v2(Linux)。空きメモリ2GB以上。

1. リポジトリをクローンして、デモ環境を起動します(初回は数分かかります)。

   ```bash
   git clone https://github.com/kionas-co-jp/linklens.git
   cd linklens/demo
   docker compose up -d --wait
   ```

2. ブラウザで http://localhost:8080/ を開き、ユーザー `Admin`、パスワード `zabbix` でログインします。
3. **監視データ > ポートマップ**(英語の画面では **Monitoring > Port map**)を開きます。
4. 疑似スイッチのケーブルを抜いて、画面と障害が変わる様子を確かめられます(約1分で反映されます)。

   ```bash
   docker compose exec switches demo unplug core-sw01 Gi1/0/1     # ケーブルを抜く
   docker compose exec switches demo reset --all                   # 元に戻す
   ```

5. 終わったら、デモ環境を削除します。

   ```bash
   docker compose down -v
   ```

ほかの操作や設定(ポート番号、Zabbixのバージョン)は [demo/README.md](demo/README.md) をご覧ください。

## 必要なもの

- Zabbix 7.0 以降。
- LLDPが有効で、SNMPv2c / v3 で LLDP-MIB(または LLDP-V2-MIB)を返すスイッチ・ルーター。Cisco機器では、CDPの隣接情報も読み取ります。
- 監視するポートが合計で約1,000を超える場合は、Zabbixサーバーの `CacheSize`(既定32MB)を確認し、必要なら増やしてください。
  LinkLensは、1ポートあたり約16KBのキャッシュを使います([ガイド](docs/guide.md#設定キャッシュcachesizeの変更))。

## インストール

1. **LinkLensを入手します**。Zabbixのフロントエンドが動いているサーバー(Dockerの場合はDockerのホスト)で実行します。

   ```bash
   git clone https://github.com/kionas-co-jp/linklens.git
   cd linklens
   ```

   [Releases](https://github.com/kionas-co-jp/linklens/releases) のzipを展開して使うこともできます。

2. **モジュールをインストールします**。

   ```bash
   sudo ./install.sh -n    # 実行する内容を確認する(何も変更しません)
   sudo ./install.sh       # インストールする
   ```

   install.sh は、パッケージやソースからインストールしたZabbixと、公式DockerイメージのWebコンテナを自動で見つけて、モジュールをインストールします。
3. **モジュールを有効にします**。Zabbixの画面で **管理 > 一般設定 > モジュール** を開き、「ディレクトリスキャン」を押して **LinkLens** を有効にします。
4. **テンプレートを取り込みます**。**データ収集 > テンプレート** で「インポート」を押し、[template/linklens_lldp_snmp.yaml](template/linklens_lldp_snmp.yaml) を
   取り込みます。
5. **スイッチ・ルーターにテンプレートをリンクします**。監視するホストにSNMPインターフェースを設定し、
   テンプレート **LinkLens LLDP by SNMP** をリンクします。数分で最初のデータが集まります。
6. **監視データ > ポートマップ** を開きます。

手動でのインストール、SNMPv3 / v1、マクロ、CLI、画面の使い方、制限事項は、[ガイド](docs/guide.md) で説明しています。

## LinkLens Pro

有料のLinkLens Proでは、次の機能が加わります。購入したPro版のzipを展開し、その中の `install.sh` を実行すると、
モジュールがPro版に入れ替わります。テンプレート、収集したデータ、マップのレイアウトはそのまま使えます
(ダッシュボードウィジェットは、**管理 > 一般設定 > モジュール** で有効にします)。

- Zabbixマップの生成(画面とcron)と、ダッシュボードウィジェット
- 配線変更の履歴と、誰がどのメッセージで確認したか(監査用)
- 未使用ポートの棚卸し
- 作業前後のポート管理表の差分と、改ざんを検出できる作業記録
- 複数のZabbixサーバーのポート管理表と変更履歴を、1つのCSVにまとめる機能
- 購入から1年間の更新版の提供とサポート

料金と購入は [製品ページ](https://kionas.co.jp/linklens/) をご覧ください。

## 不具合の報告

特定の機器の情報が正しく表示されないときは、GitHubでIssueを作り、テンプレート「機器の情報が正しく表示されない」を選んでください。
機器のSNMPの値の取り方は、[ガイド](docs/guide.md#不具合の報告) にあります。

## ライセンス

テンプレート(`template/`)は [MIT License](template/LICENSE)、それ以外は [AGPL-3.0-only](LICENSE) です。Copyright (c) 2026 Kionas Inc.
