# Dockerで試す

[English](README.md) | **日本語**

Docker上でZabbix 7.0と疑似スイッチを起動し、テンプレートの取り込み、モジュールの有効化、ホストの登録までを自動で行うデモ環境です。

必要なもの: Docker Desktop(Windows / Mac)、または Docker Engine と Compose v2(Linux)。空きメモリ2GB以上。

## 起動

```bash
cd demo
docker compose up -d --wait     # 初回は数分かかります
```

ブラウザで http://localhost:8080/ を開き、ユーザー `Admin`、パスワード `zabbix` でログインして、**監視データ > ポートマップ**
(英語の画面では **Monitoring > Port map**)を開きます。

起動の進み具合は `docker compose logs -f switches` で確認できます。`Ready:` と表示されたら準備完了です。

## デモの内容

| 機器 | ポート | 内容 |
|---|---|---|
| core-sw01/02 | 24 x 1G + 4 x 10G | コアスイッチ。コア間の2本と、rt01、ESXi x3、access-sw01/02 へのリンク |
| access-sw01 | 16 x 1G + 2 x 1G アップリンク | 1F。AP、IP電話、PC、プリンター |
| access-sw02 | 48 x 1G + 4 x 10G | 2F。AP x2、IP電話 x12、PC x16、プリンター x2、カメラ、NAS |
| edge-sw01 | 8 x 1G | 2F会議室(access-sw02の配下) |

- **障害**: 最初のデータ収集のあと、6本のケーブルが自動で抜かれます(PC、IP電話、access-sw02 の冗長アップリンク)。
  **監視データ > 障害** に、障害「Link down」と「LLDP neighbor changed」が表示されます。高使用率のポート(core-sw01 Te1/1/1 など)は、15分後に障害「High bandwidth usage」が発生します。
- **検索**: 「検索」タブで、MACアドレス(`00:aa:bb:00:02:03` など)やIPアドレスから、機器がつながっているポートを探せます。
  「2つのアドレス間の経路」に `192.168.50.10` と `192.168.60.20` を入力すると、経路表をたどった経路が表示されます。
- access-sw02 は、Cisco IOS と同じ応答をします(VLANをCiscoのMIBで返し、MACアドレス表をVLANごとに返します)。
- 「Pro」の印が付いた機能(Zabbixマップの生成、ポート管理表のCSV出力、変更履歴、未使用ポート、位置の履歴など)は、**LinkLens Pro** で使えます。

## 配線の変更を試す

`demo` ディレクトリで実行します。

```bash
docker compose exec switches demo unplug core-sw01 Gi1/0/1              # ケーブルを抜く(両端のポートがダウンになる)
docker compose exec switches demo move access-sw01 port1.0.1 port1.0.14 # 別のポートに差し替える
docker compose exec switches demo status                                # 収集の状況と、現在の配線の変更
docker compose exec switches demo undo                                  # 直前の変更を戻す
docker compose exec switches demo reset --all                           # すべて元に戻す(最初に抜いたケーブルも)
```

変更は1分ほどで画面に反映されます。

## CLIを試す

```bash
docker compose exec -T switches demo cli find 00:aa:bb:00:02:03          # 機器がつながっているポート
docker compose exec -T switches demo cli path 192.168.50.10 192.168.60.20 # 2つのアドレス間の経路
docker compose exec -T switches demo cli --lang ja discover > discovered.csv # Zabbix未登録のネットワーク機器(LLDP / CDP)
```

## 停止と削除

```bash
docker compose stop        # 停止(データは残ります。docker compose up -d --wait で再開)
docker compose down -v     # コンテナとデータ(ZabbixのDB、配線の変更、マップのレイアウト)を削除
```

## 設定

| 環境変数 | 既定値 | 内容 |
|---|---|---|
| `LINKLENS_HTTP_PORT` | 8080 | ブラウザで開くポート(このPCからのみ接続できます) |
| `ZBX_VERSION` | 7.0 | Zabbixのバージョン(例: `7.4`、`8.0`) |
| `LINKLENS_TZ` | Asia/Tokyo | 画面のタイムゾーン |

例: `LINKLENS_HTTP_PORT=8090 ZBX_VERSION=8.0 docker compose up -d --wait`

一度起動した環境でZabbixのバージョンを変えると、DBがアップグレードされ、元のバージョンに戻せなくなります。
別のバージョンを試す場合は、先に `docker compose down -v` でデータを削除してください。

実際の環境にインストールする方法は、[README](../README.jp.md) の「インストール」をご覧ください。
