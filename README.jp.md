# LinkLens for Zabbix

[English](README.md) | **日本語**

[![Tests](https://github.com/kionas-co-jp/linklens/actions/workflows/tests.yml/badge.svg)](https://github.com/kionas-co-jp/linklens/actions/workflows/tests.yml)

ZabbixがSNMPで集めたポートとLLDP / CDPの情報から、**機器の外観図、ネットワーク図、ポート管理表** を自動で作るZabbix拡張です。
Zabbix 7.0 以降に、テンプレートとフロントエンドのモジュールを入れるだけで使えます。

> これは **無料版** です。Zabbixマップの生成、ダッシュボードウィジェット、配線変更の監査などは有料の **LinkLens Pro** の機能です(「[LinkLens Pro](#linklens-pro)」を参照)。

| 機器外観図 | マップ |
|---|---|
| ![機器外観図](docs/screenshot_face_free.png) | ![マップ](docs/screenshot_map_view_free.png) |

## できること

- **機器外観図**: ポートの状態と使用率を色で表示します。ポートをクリックすると、対向機器、VLAN、通信量、エラーが表示されます。
  LAG、デュプレックス、STPの状態、PoEの給電、トランシーバーの種別と光レベル(受信・送信)も、ポートごとに表示します。
  ホスト名の横には機器の型番とPoEの給電量(使用中の電力 / 定格電力)を表示し、型番にカーソルを合わせると、シリアル番号とソフトウェアのバージョンも表示します。
  ポートの並べ方(1段 / 2段、スタックメンバーやスロットごとの筐体、非表示にするポート)は、型番ごと、またはホストごとに変更できます。
- **マップ**: LLDP / CDPからネットワーク図を自動で描き、Zabbixの障害と使用率を重ねて表示します。
  機器や線を追加して自由に編集し、名前を付けて共有できます。両端で速度、デュプレックスが食い違う線には「⚠」を付けます。
  - **VLAN表示**: VLANを1つ選ぶと、そのVLANが通る機器と線だけを表示します。線の両端でVLANの設定が食い違っている箇所
    (トランクで通すVLANの設定漏れ、ネイティブVLANの違いなど)は、オレンジの破線で示します。
  - **L3表示**: ルーター・L3スイッチのIPアドレスから、サブネットとそのつながりを描きます。OSPF / BGP の隣接も線で示します。
- **ポート管理表**: 全ポートを1つの表で検索できます(CSVの出力はLinkLens Proの機能です)。
- **検索欄**: どのタブからでも、MACアドレス、IPアドレス、ホスト名から、その機器がつながっているスイッチのポートを探せます。MACアドレスにはメーカー名を表示します。
- **Zabbix未登録のネットワーク機器**: LLDP / CDP の対向機器のうち、スイッチまたはルーターの機能を持ち、Zabbixに未登録のものを一覧にし、
  見つけたスイッチと同じテンプレートで、無効のホストとして登録できます。
- **配線変更の検知**: ポートの対向機器が変わると、Zabbixでトリガー「LLDP neighbor changed」の障害が発生します。
- **LLDPを送らない機器**(PC、プリンターなど)も、スイッチのMACアドレス表から推定して表示できます。
- **Cisco IOS / IOS XE** のVLANとMACアドレス表(VLANごとに取得)にも対応しています。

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

ほかの操作や設定(ポート番号、Zabbixのバージョン)は [demo/README.jp.md](demo/README.jp.md) をご覧ください。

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
   特権管理者のAPIトークンを渡すと、手順3と4も自動で行います。古い版のテンプレートがあれば、更新します([ガイド](docs/guide.md#4-モジュールの有効化))。
3. **モジュールを有効にします**。Zabbixの画面で **管理 > 一般設定 > モジュール** を開き、「ディレクトリスキャン」を押して **LinkLens** を有効にします。
4. **テンプレートを取り込みます**。**データ収集 > テンプレート** で「インポート」を押し、[template/linklens_lldp_snmp.yaml](template/linklens_lldp_snmp.yaml) を
   取り込みます。
5. **スイッチ・ルーターにテンプレートをリンクします**。監視するホストにSNMPインターフェースを設定し、
   テンプレート **LinkLens LLDP by SNMP** をリンクします。数分で最初のデータが集まります。
6. **監視データ > ポートマップ** を開きます。

手動でのインストール、SNMPv3、マクロ、CLI、画面の使い方、制限事項は、[ガイド](docs/guide.md) で説明しています。

## LinkLens Pro

有料のLinkLens Proでは、次の機能が加わります。購入したPro版のzipを展開し、その中の `install.sh` を実行すると、
モジュールがPro版に入れ替わります。収集したデータとマップのレイアウトはそのまま使えます。テンプレートには、
Pro版の機能が使うアイテムが加わります。`install.sh` に特権管理者のAPIトークンを渡すと、テンプレートもPro版に自動で更新します。
渡さない場合は、Pro版のzipに入っているテンプレートを **データ収集 > テンプレート** でインポートしてください。
ダッシュボードウィジェットは、**管理 > 一般設定 > モジュール** で有効にします。

- Zabbixマップの生成(画面とcron)と、ダッシュボードウィジェット
- 配線変更の履歴と、誰がどのメッセージで確認したか(監査用)
- 未使用ポートの棚卸し
- 新規機器の検知(それまでどのスイッチにもなかったMACアドレスの機器と、確認の記録)
- ポート管理表のCSV出力(画面と、CLI・cron)
- 作業前後のポート管理表の差分と、改ざんを検出できる作業記録
- 複数のZabbixサーバーのポート管理表と変更履歴を、1つのCSVにまとめる機能
- 機器の位置の履歴(MACアドレスが、いつ、どのポートで検出されたか)
- NetBoxに登録したケーブルと、実際の配線(LLDP / CDP)の照合
- マップのdraw.io形式での書き出し(draw.ioで開いて編集でき、Visio形式にも変換できます)
- 構成資料のExcel出力(構成図、機器一覧、結線表、機器ごとのポート管理表を1つのブックに。画面と同じ言語で)
- 購入から1年間の更新版の提供とサポート

料金と購入は [製品ページ](https://kionas.co.jp/linklens/) をご覧ください。

## 不具合の報告

特定の機器の情報が正しく表示されないときは、GitHubでIssueを作り、テンプレート「機器の情報が正しく表示されない」を選んでください。
機器のSNMPの値の取り方は、[ガイド](docs/guide.md#不具合の報告) にあります。

## ライセンス

テンプレート(`template/`)は [MIT License](template/LICENSE)、それ以外は [AGPL-3.0-only](LICENSE) です。Copyright (c) 2026 Kionas Inc.

「LinkLens」の名称とロゴは、株式会社 Kionas の商標です。AGPLの第7条(e)に基づき、これらを使う権利は許諾しません。改変した版や、LinkLensをもとにした製品・サービスでは、名称とロゴを自らの名前として使うことも、当社が作った・推奨しているかのように使うこともできません。LinkLensをもとにしたことを、出所を示すために記載するのはかまいません。
