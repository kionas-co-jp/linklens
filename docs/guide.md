# LinkLens ガイド

**日本語** | [English](guide.en.md)

[README](../README.jp.md) では省いた、詳しい手順と設定をまとめています。

- [動作要件](#動作要件)
- [インストール](#インストール)
- [CLI](#cli)
- [画面の使い方](#画面の使い方)
- [大規模な環境](#大規模な環境)
- [制限事項](#制限事項)
- [不具合の報告](#不具合の報告)

## 動作要件

- **Zabbix**: 7.0 以降(サーバー、プロキシ、フロントエンド)。
- **機器**: LLDPが有効で、SNMPで IF-MIB と、LLDP-MIB(`1.0.8802.1.1.2`)または LLDP-V2-MIB(`1.3.111.2.802.1.1.13`)を読み取れること。
  Cisco機器では、CDP(CISCO-CDP-MIB)の隣接情報も読み取ります。
- **SNMP**: v2c または v3。
- **CLI**(使う場合): Python 3.8 以降と `requests`。
- **Zabbixサーバー**: 監視するポート1つあたり約16KBの設定キャッシュを使います(「[設定キャッシュ(CacheSize)の変更](#設定キャッシュcachesizeの変更)」を参照)。

## インストール

1. [機器の準備](#1-機器の準備)
2. [LinkLensの入手](#2-linklensの入手)
3. [モジュールのインストール](#3-モジュールのインストール)
4. [モジュールの有効化](#4-モジュールの有効化)
5. [テンプレートの取り込み](#5-テンプレートの取り込み)
6. [ホストへのテンプレートのリンク](#6-ホストへのテンプレートのリンク)
7. [動作の確認](#7-動作の確認)

### 1. 機器の準備

監視するスイッチ・ルーターで、LLDPとSNMPを有効にします。次は Cisco IOS の例です。

```
lldp run
snmp-server community <コミュニティ名> RO
```

- SNMPv3 の場合は、ビューにLLDPのMIBを含めてください(「[SNMPv3](#snmpv3)」を参照)。
- 隣接する機器(サーバー、無線AP、電話機など)でもLLDPまたはCDPを有効にすると、それらの機器もマップに表示されます。

### 2. LinkLensの入手

Zabbixのフロントエンドが動いているサーバー(Dockerの場合はDockerのホスト)で、LinkLensを入手します。

```bash
git clone https://github.com/kionas-co-jp/linklens.git
cd linklens
```

[Releases](https://github.com/kionas-co-jp/linklens/releases) のzipを展開して使うこともできます。

### 3. モジュールのインストール

`install.sh` は、Zabbixのフロントエンドの場所を自動で見つけて、モジュールをインストールします。手動でインストールする場合は「[手動でインストールする](#手動でインストールする)」をご覧ください。

1. 実行する内容を確認します(何も変更しません)。

   ```bash
   sudo ./install.sh -n
   ```

2. インストールします。Dockerの場合は、Webコンテナを作り直す前に確認を求められます(端末以外から実行する場合は `-y` を付けてください)。

   ```bash
   sudo ./install.sh
   ```

**パッケージやソースからインストールしたZabbix**の場合、`install.sh` は次の処理を行います。

- モジュールを `<フロントエンド>/modules/` にコピーします(7.0 のパッケージは `/usr/share/zabbix/modules/`、7.2 以降のパッケージは `/usr/share/zabbix/ui/modules/`)。
- マップのレイアウトの保存先として `/var/lib/zabbix-linklens` を作成し、Webサーバーの実行ユーザー(apache、nginx など)に書き込み権限を与えます。
  SELinuxが有効な場合は、SELinuxのラベルも設定します。

**公式Dockerイメージ**(`zabbix/zabbix-web-*`)の場合は、Dockerのホストで実行します。`install.sh` は次の処理を行います。

- モジュールをホストの `/opt/linklens/` に置き、レイアウトの保存先 `/var/lib/zabbix-linklens` を作成します。
- Composeファイルと同じディレクトリに `docker-compose.override.yml` を作成して、この2つをWebコンテナにマウントし、Webコンテナを作り直します。既存のComposeファイルは書き換えません。
- 次の場合は、Webコンテナを作り直さず、Composeファイルに追加する内容と実行するコマンドを表示します。表示に従ってComposeファイルを修正し、`docker compose up -d` を実行してください。
  - `docker-compose.override.yml` をすでに自分で作成している
  - `-f` でComposeファイルを指定して起動している、または `docker run` で起動している
  - `${ZBX_VERSION}` などの環境変数を指定して起動している(sudo では環境変数が引き継がれないため、別のイメージで作り直されるおそれがあります)

**よく使うオプション**

| オプション | 使う場面 |
|---|---|
| `--frontend DIR` | フロントエンドが見つからない、または複数ある(`zabbix.php` のあるディレクトリを指定) |
| `--container NAME` | Webコンテナが複数ある |
| `--docker` | パッケージ版とDockerの両方が見つかった(Docker側にインストールする) |
| `--layout-dir DIR` | レイアウトの保存先を変更する |
| `--web-user USER` | Webサーバーの実行ユーザーを自動で見つけられない(Dockerでは `uid:gid` で指定) |
| `-y` | 確認せずに進める |

すべてのオプションは `./install.sh --help` で確認できます。

### 4. モジュールの有効化

**管理 > 一般設定 > モジュール** を開き、「ディレクトリスキャン」を押して、**LinkLens** を有効にします。
**監視データ** メニューに **ポートマップ** が追加されます。

`install.sh` に特権管理者のAPIトークンを渡すと、この手順と手順5も自動で行います(python3 が必要です)。

```bash
read -rs ZABBIX_TOKEN && export ZABBIX_URL=https://zabbix.example.com/ ZABBIX_TOKEN
sudo --preserve-env=ZABBIX_URL,ZABBIX_TOKEN ./install.sh
```

### 5. テンプレートの取り込み

**データ収集 > テンプレート** で「インポート」を押し、`template/linklens_lldp_snmp.yaml` を取り込みます。

`install.sh` にAPIトークンを渡した場合(手順4)は、`install.sh` がテンプレートをインポートします。
古い版のテンプレートがあれば、次のように更新します。

- アイテムなどは削除しません。新しい版にないアイテムも、履歴とともにテンプレートとホストに残ります。
- テンプレートのマクロに設定した値は、そのまま残します。
- 更新前のテンプレートを `/var/tmp/linklens-template-<日時>-*.yaml` に書き出します。この手順でインポートすると、元に戻せます。
- 同じ版か新しい版のテンプレートと、名前を変えたテンプレートは変更しません。

### 6. ホストへのテンプレートのリンク

1. **データ収集 > ホスト** で、監視するスイッチ・ルーターを開きます(新しく登録する場合は「ホストの作成」を押します)。
2. **インターフェース** にSNMPのインターフェースがなければ追加し、IPアドレス、SNMPのバージョン、コミュニティ(v3の場合は認証情報)を設定します。
3. **テンプレート** に **LinkLens LLDP by SNMP** を追加し、「更新」を押します。機器メーカーのテンプレートと同時にリンクしても問題ありません。

### 7. 動作の確認

1. 数分後に **監視データ > 最新データ** を開き、そのホストのアイテム `LinkLens: port table, part 0 (JSON)` に値が入っていることを確認します。
2. **監視データ > ポートマップ** を開き、機器外観図とマップを確認します。

値が入らない場合は、ホストのアイテム一覧を名前「LinkLens」で絞り込み、状態が「取得不可」のアイテムのエラーメッセージを確認してください
(原因の多くは、SNMPの設定の誤りか、SNMPv3のビューの不足です)。

### 更新

新しい版を入手し(`git pull`、またはzipの展開)、もう一度 `sudo ./install.sh` を実行します。

- `install.sh` は、以前の版を `/var/tmp/linklens-backup-<日時>/` にコピーしてから入れ替えます。入れ替えに失敗した場合は、以前の版に戻します。
- マップのレイアウトと保存先の設定は、そのまま残ります。
- テンプレートが更新された場合は、APIトークンを渡していれば `install.sh` が更新します(手順5)。渡していない場合は、もう一度取り込んでください。
  画面からインポートすると、反映する前に変更点を確認できます。「存在しない場合に削除」をオンにすると、新しい版にないアイテムが
  リンク済みのホストからも履歴ごと削除されます。

### アンインストール

1. **管理 > 一般設定 > モジュール** で **LinkLens** を無効にします。
2. モジュールのディレクトリ(`<フロントエンド>/modules/LinkLens`。Dockerでは `/opt/linklens/LinkLens`)を削除します。Dockerの場合は、Composeファイルからマウントの設定も削除します。
3. 不要なら、レイアウトの保存先 `/var/lib/zabbix-linklens` と、テンプレート **LinkLens LLDP by SNMP** を削除します。

### 手動でインストールする

**パッケージやソースからインストールしたZabbix**

1. モジュールをコピーします。

   ```bash
   sudo cp -r module/LinkLens /usr/share/zabbix/modules/      # 7.2 以降のパッケージは /usr/share/zabbix/ui/modules/
   ```

   ソースからインストールした場合は、`zabbix.php` のあるディレクトリの `modules/` に置きます。
2. レイアウトの保存先を作成し、Webサーバーの実行ユーザーに書き込み権限を与えます(次の例は apache の場合です。nginx と php-fpm の場合は、php-fpm の実行ユーザーにします)。

   ```bash
   sudo mkdir -p /var/lib/zabbix-linklens
   sudo chown apache:apache /var/lib/zabbix-linklens && sudo chmod 770 /var/lib/zabbix-linklens
   # SELinux が有効な場合
   sudo semanage fcontext -a -t httpd_sys_rw_content_t "/var/lib/zabbix-linklens(/.*)?"
   sudo restorecon -Rv /var/lib/zabbix-linklens
   ```

3. `modules/LinkLens/manifest.json` の `"layout_dir": ""` を `"layout_dir": "/var/lib/zabbix-linklens"` に変更します。
4. 「[4. モジュールの有効化](#4-モジュールの有効化)」に進みます。

**公式Dockerイメージ**

1. モジュールをホストにコピーし、レイアウトの保存先を作成します(`1997:1995` は、公式イメージでWebサーバーを実行するユーザーのuidとgidです)。

   ```bash
   sudo mkdir -p /opt/linklens && sudo cp -r module/LinkLens /opt/linklens/
   sudo mkdir -p /var/lib/zabbix-linklens
   sudo chown 1997:1995 /var/lib/zabbix-linklens && sudo chmod 770 /var/lib/zabbix-linklens
   ```

2. Composeファイルと同じディレクトリの `docker-compose.override.yml` に、Webコンテナのマウントを書きます(サービス名は、既存のComposeファイルにあるWebコンテナのサービス名に合わせてください)。

   ```yaml
   services:
     zabbix-web:
       volumes:
         - /opt/linklens/LinkLens:/usr/share/zabbix/modules/LinkLens:ro
         - /var/lib/zabbix-linklens:/usr/share/zabbix/modules/LinkLens/data
   ```

   SELinuxが有効なホストでは、マウントの末尾に `z` を付けます(`:ro,z`、`:z`)。`docker run` の場合は、同じ2つのマウントを `-v` で指定します。
3. Webコンテナを作り直します。

   ```bash
   docker compose up -d zabbix-web
   ```

4. 「[4. モジュールの有効化](#4-モジュールの有効化)」に進みます。

更新するときは、新しい版のディレクトリで `sudo cp -r module/LinkLens/. /opt/linklens/LinkLens/` を実行してから、
`docker compose restart zabbix-web` を実行します。

### レイアウトの保存先

マップのレイアウトは `layout_<hash>.php`、機器外観図のレイアウトは `panel_<hash>.php` という名前のファイルに保存されます。保存先は `manifest.json` の `config.layout_dir` で指定し、
空の場合は `modules/LinkLens/data/` になります。保存先は、Webの公開ディレクトリの外(`/var/lib/zabbix-linklens` など)にしてください。
ファイルの先頭にはPHPのガード行がありますが、Webサーバーが .php ファイルをPHPとして実行しない設定の場合は、ログインせずにファイルを読めてしまいます。

### テンプレートのマクロ

| マクロ | 既定値 | 内容 |
|---|---|---|
| `{$LINKLENS.INTERVAL}` | `1m` | 取得間隔。機器の負荷が気になる場合は長くする |
| `{$LINKLENS.HISTORY}` | `90d` | ポート・隣接情報の履歴(配線変更のログ)の保持期間 |
| `{$LINKLENS.IFTYPE.MATCHES}` | `^(6\|62\|69\|117)$` | 物理ポートとみなす ifType |
| `{$LINKLENS.IFNAME.NOT_MATCHES}` | `^(Vl\|Vlan\|…)` | 除外する ifName |
| `{$LINKLENS.LLDPV2.OID}` | `1.3.111.2.802.1.1.13.1.4` | walk する LLDP-V2-MIB の範囲(`1.3.6.1.2.1.1.5` にすると読まない) |
| `{$LINKLENS.LLDP.LOCALPORT.MODE}` | `auto` | LLDPのポート番号とインターフェースの対応付けの方法。「LLDP未対応付け」が表示される場合は `name` か `ifindex` にする |
| `{$LINKLENS.LINKDOWN.ENABLED}` | `1` | リンクダウンのトリガー(`{$LINKLENS.LINKDOWN.ENABLED:"Gi1/0/5"}=0` で、ポートごとに無効にできる) |
| `{$LINKLENS.NBRCHANGE.ENABLED}` | `1` | 配線変更(LLDP neighbor changed)のトリガー |
| `{$LINKLENS.UTIL.WARN}` | `80` | 使用率の警告のしきい値(%) |
| `{$LINKLENS.MAC.INTERVAL}` / `{$LINKLENS.MAC.HISTORY}` | `10m` / `7d` | MACアドレス表・ARP表・IPアドレスの取得間隔と、保持期間(ポートの詳細と経路の情報も同じ期間)。位置の履歴(Pro)は、この保持期間までさかのぼれる |
| `{$LINKLENS.DETAIL.INTERVAL}` | `10m` | ポートの詳細(LAG、デュプレックス、STP、PoE)、光レベル、CiscoのVLAN、OSPF / BGP の隣接、経路表の取得間隔 |
| `{$LINKLENS.SNMP.TIMEOUT}` | `15s` | SNMPの取得(walk)のタイムアウト。1回の応答ごとではなく、1つのアイテムのwalk全体にかかる時間。アイテムが `only partial data received ... timed out` で取得不可になる場合は長くする(「[取得のタイムアウト](#取得のタイムアウト)」を参照) |
| `{$LINKLENS.HALFDUPLEX.ENABLED}` | `1` | 半二重でリンクアップしているポートがあるときのトリガー |
| `{$LINKLENS.ROUTE.MAX}` | `2000` | 経路表を読む機器の、経路数の上限。経路数がこれを超える機器(BGPのフルルートを持つルーターなど)の経路表は読まない。`0` にすると、経路表を読まない |
| `{$LINKLENS.CISCO.FDB}` | `0` | `1` にすると、Cisco IOS / IOS XE のMACアドレス表をVLANごとに取得する(「[Cisco IOS / IOS XE のMACアドレス表](#cisco-ios--ios-xe-のmacアドレス表)」を参照) |
| `{$LINKLENS.CISCO.FDB.OPTIONS}` / `{$LINKLENS.CISCO.FDB.TIMEOUT}` | 空 / `60s` | CiscoのMACアドレス表の取得に使う Net-SNMP のオプション(SNMPv3、ポート番号)と、タイムアウト |

正規表現のマクロには、バックスラッシュと引用符を使わないでください。

### 取得のタイムアウト

アイテムが `only partial data received, cannot retrieve OID ... timed out` で取得不可になる場合は、そのホストのマクロ
`{$LINKLENS.SNMP.TIMEOUT}`(既定値 `15s`)を長くします。Zabbixの `walk[]` のタイムアウトは、1回の応答ごとではなく、
1つのアイテムのwalk全体にかかります。そのため、応答の遅い機器やポートの多い機器では、既定値では足りないことがあります。

1. **データ収集 > ホスト** で対象のホストを開き、「マクロ」タブで「継承したマクロとホストマクロ」を選びます。
2. `{$LINKLENS.SNMP.TIMEOUT}` の「変更」を押し、値を `30s` などにして「更新」を押します(最長 `600s`)。
3. 次の取得で、アイテムが取得可能に戻ることを確認します。戻らない場合は、さらに長くします。
   取得間隔はアイテムによって異なり、型番とシリアル番号のアイテムは1時間ごとです。
   シリアル番号のアイテム(`linklens.device.serial`)だけが取得不可のままの場合は、型番などの表示には影響しません
   (トランシーバーのシリアル番号に応答しない機器があります)。

多くの機器で起きる場合は、テンプレートのマクロの値を変えることもできます。ただし、テンプレートを取り込み直すと既定値に戻ります。
LLDP-MIB で隣接機器を返す機器では、ホストの `{$LINKLENS.LLDPV2.OID}` を `1.3.6.1.2.1.1.5` にすると、LLDP-V2-MIB を読まない分、取得が速くなります。

応答の遅いスタック構成の機器などで、1回の取得に1分近くかかる場合は、次も見直してください。

- ホストの `{$LINKLENS.INTERVAL}`(既定値 `1m`)を `2m` などに長くする(取得が次の取得に重ならないようにします)。
- ホストのSNMPインターフェースの「最大繰り返し回数」(既定値 `10`)を `30` などに増やす(1回の応答で受け取る行が増え、往復の回数が減ります)。

### SNMPv3

機器のSNMPv3のビューに、LLDP-MIB(`1.0.8802.1.1.2`)または LLDP-V2-MIB(`1.3.111.2.802.1.1.13`)と `1.3.6.1.2.1` を含めてください
(CiscoのCDPを使う場合は `1.3.6.1.4.1.9.9.23` も含めます)。含めないと、ポートは表示されても、隣接機器が表示されません。次は Cisco IOS の例です。

```
snmp-server view LINKLENS iso included
snmp-server group LINKLENS-G v3 priv read LINKLENS
snmp-server user zabbix LINKLENS-G v3 auth sha <認証パスフレーズ> priv aes 128 <暗号化パスフレーズ>
```

### Cisco IOS / IOS XE のMACアドレス表

Cisco IOS / IOS XE のVLAN(アクセスVLAN、トランクで通すVLAN、音声VLAN)は、設定を追加しなくても表示されます。

MACアドレス表は、次の設定をすると取得できます。Cisco IOS は、MACアドレス表をVLANごとにしか返しません
(SNMPv2c ではコミュニティ `<コミュニティ名>@<VLAN番号>`、SNMPv3 ではコンテキスト `vlan-<VLAN番号>` を指定します)。
ZabbixのSNMPアイテムではこの指定ができないため、テンプレートは、外部チェックのスクリプト `linklens_ciscofdb.sh` でVLANを1つずつ読み取ります。

1. Zabbixサーバーに、Net-SNMP のコマンド(`snmpbulkwalk`)をインストールします。プロキシ経由で監視している場合は、そのプロキシにインストールします(手順2も同じです)。

   ```bash
   sudo dnf install net-snmp-utils      # RHEL 系
   sudo apt install snmp                # Debian / Ubuntu
   ```

2. スクリプトを、外部チェックのディレクトリ(`zabbix_server.conf` の `ExternalScripts`)にコピーします。

   ```bash
   sudo ./install.sh --external-scripts /usr/lib/zabbix/externalscripts
   ```

3. Ciscoのホストで、マクロ `{$LINKLENS.CISCO.FDB}` を `1` にします。コミュニティには、ホストのマクロ `{$SNMP_COMMUNITY}` の値を使います。
   10分ほどで、アイテム「LinkLens: MAC address table, per vlan (JSON)」が作成され、値が入ります。
4. SNMPv3 の場合は、マクロ `{$LINKLENS.CISCO.FDB.OPTIONS}` に Net-SNMP のオプションを指定します
   (例: `-v3 -l authPriv -u zabbix -a SHA -A <認証パスフレーズ> -x AES -X <暗号化パスフレーズ>`。値に空白は使えません)。
   パスフレーズを含むので、マクロの種類は「隠しテキスト」にしてください。
   指定できるのは、SNMPのバージョンとSNMPv3のセキュリティのオプション(`-v` `-l` `-u` `-a` `-A` `-x` `-X` `-e` `-E`)と `port=` だけです
   (このマクロはホストを編集できるユーザーが設定できるため、ファイルを書き込むオプションなどは受け付けません)。
   機器では、グループにVLANごとのコンテキストへのアクセスを許可します。

   ```
   snmp-server group LINKLENS-G v3 priv context vlan- match prefix read LINKLENS
   ```

- SNMPのポートが161でない場合は、`{$LINKLENS.CISCO.FDB.OPTIONS}` に `port=1161` のように指定します。
- 公式のDockerイメージ(`zabbix/zabbix-server-*`)には、Net-SNMP のコマンドが入っていません。`apk add net-snmp-tools`(Alpineのイメージの場合)を
  追加したイメージを作り、スクリプトを `/usr/lib/zabbix/externalscripts` にマウントしてください。
- VLANの数が多い機器で取得がタイムアウトする場合は、`{$LINKLENS.CISCO.FDB.TIMEOUT}` を長くします(最長 `600s`)。
- VLANの一覧は読めても、どのVLANのMACアドレス表も読めない場合(`<コミュニティ>@<VLAN>` やコンテキスト `vlan-<VLAN>` に権限がない場合)は、
  アイテムが「nothing read from the VLANs」というメッセージで取得不可になります。上記のコミュニティやSNMPv3のグループの設定を確認してください。

### Zabbix未登録のネットワーク機器の追加

検索タブの「Zabbix未登録のネットワーク機器」と CLI の `discover --register` は、LLDP / CDP の対向機器が通知した管理アドレスで、ホストを登録します。
テンプレート・ホストグループ・プロキシは、その機器を見つけたスイッチと同じです。

対象は、スイッチまたはルーターの機能(LLDP の Bridge / Router、CDP の Switch / Router)を通知している機器です。
無線APや、仮想スイッチを持つ仮想化ホスト(ESXi など)も対象になります。IP電話(Telephone)や端末(Station)を通知している機器は、
PC接続ポートのために Bridge も通知していても対象にしません。

一覧は、スイッチとルーターを先に、無線AP(WLAN を通知している機器)と仮想化ホスト(ポートIDにMACアドレスを通知している機器)を後にして、
それぞれ管理アドレスの順に並べます。

ホストは、ステータスが「無効」の状態で **データ収集 > ホスト** に登録されます。SNMPの認証情報(コミュニティやSNMPv3の認証情報)はコピーしません。

- SNMPのバージョンとポートはスイッチと同じです。コミュニティは `{$SNMP_COMMUNITY}`(テンプレートやグローバルのマクロの値)を参照し、SNMPv3の場合はセキュリティ名も認証も空です。
- コピーするマクロは `{$LINKLENS.…}` だけです(認証情報を含むことがある `{$LINKLENS.CISCO.FDB.OPTIONS}` と、種類が「隠しテキスト」のマクロはコピーしません)。
- 監視するときは、必要に応じてSNMPの認証情報などを設定し、ホストを有効にしてください。

## CLI

CLIを使うと、機器の検索、2つのアドレス間の経路、Zabbix未登録のネットワーク機器の一覧と登録を、コマンドやcronで実行できます。
ポート管理表のCSVの保存(`csv`、`snapshot`)は、LinkLens Proの機能です。

1. Python 3.8 以降と `requests` を用意します。

   ```bash
   sudo dnf install python3-requests      # RHEL 系
   sudo apt install python3-requests      # Debian / Ubuntu
   ```

2. CLIを置きます。翻訳ファイル(`locale/`)も一緒にコピーします。

   ```bash
   sudo mkdir -p /opt/linklens
   sudo cp cli/*.py /opt/linklens/
   sudo cp -r module/LinkLens/locale /opt/linklens/
   ```

3. APIトークンを作成します(**ユーザー設定 > APIトークン** で「APIトークンの作成」を押します)。
4. 試しに実行してみます。

   ```bash
   export ZABBIX_URL=https://zabbix.example.com/
   read -rs ZABBIX_TOKEN && export ZABBIX_TOKEN
   python3 /opt/linklens/linklens_cli.py find 00:aa:bb:00:01:02                        # 機器がつながっているポートを探す(MAC、IP、ホスト名)
   python3 /opt/linklens/linklens_cli.py path 10.0.10.5 192.168.60.20                  # 2つのIPv4アドレスの間の経路
   python3 /opt/linklens/linklens_cli.py discover -g "Network/Core" -o new.csv         # Zabbixに未登録のネットワーク機器
   python3 /opt/linklens/linklens_cli.py discover -g "Network/Core" --match "^sw-" --register --dry-run   # 登録するホストの確認(--dry-run を外すと登録)
   ```

5. 定期的に実行する場合は、cronの設定例をコピーし、URL、トークン、ホストグループを書き換えます。設定例ではユーザー `zabbix` で実行するため、
   保存先のディレクトリとログファイルを、`zabbix` が書き込める状態で作成します。

   ```bash
   sudo cp cli/linklens.cron.example /etc/cron.d/linklens && sudo chmod 600 /etc/cron.d/linklens   # トークンを書き込むので 600
   sudo install -d -o zabbix /var/lib/linklens /var/lib/linklens/snapshots
   sudo install -o zabbix -m 640 /dev/null /var/log/linklens.log
   ```

- APIトークンのユーザーには、対象のホストの参照権限だけを与えてください。
- APIトークンは `--token` ではなく環境変数で渡してください(`--token` は他のユーザーから `ps` で見えます)。
- CSVの見出しの言語は `--lang ja` などで指定します(指定しない場合は、環境変数 `LINKLENS_LANG`、`LANG` の順に参照します)。
- `discover`: LLDP / CDP で見つかった、Zabbixに未登録の機器のうち、スイッチまたはルーターの機能を持つものを出力します(管理アドレスがわかるものだけ)。
  `--register` を付けると、見つけたスイッチと同じテンプレート・ホストグループ・プロキシで、ステータスが「無効」のホストとして登録します
  (`--dry-run` で、登録するホストの確認だけができます)。APIトークンのユーザーには、ホストグループへの書き込み権限が必要です。
  登録したホストは、無効のままでも次から候補に出ません(「[Zabbix未登録のネットワーク機器の追加](#zabbix未登録のネットワーク機器の追加)」を参照)。
- `csv`、`snapshot`、`maps`、`diff`、`history`、`unused`、`work`、`netbox`、`find --history`、`--servers` はLinkLens Proの機能です。

## 画面の使い方

**監視データ > ポートマップ** で、ホストグループとホストを選んで表示します。

- **機器外観図**: ポートの色は使用率(緑が0%、赤が100%)を表し、灰色はダウンしているポートです。青い点はLLDPの隣接機器があること、赤い枠はリンクダウンの障害を示します。
  PoEで給電しているポートには黄色の点、LAGのメンバーのポートには白い線、トランシーバーを検出したポートには水色のひし形が付き、半二重のポートとSTPでブロックしているポートは破線の枠で示します。
  ポートにカーソルを合わせると、LAG、デュプレックス、STPの状態、PoE、トランシーバーの種別、光レベルが表示されます。
  ホスト名の横には機器の型番を表示します(スタック構成では「C9300-48P ×2」のように台数も)。型番にカーソルを合わせると、シリアル番号(スタック構成では全台分)、ソフトウェアのバージョン、システム説明(sysDescr)が表示されます。型番をクリックすると、この表示が開いたままになり、文字を選択してコピーできます(ほかの場所をクリックするか、Escキーで閉じます)。マップでは、機器にカーソルを合わせると型番が表示されます。
  各機器の下の「接続一覧」は、絞り込み欄の横のボタン(上下の矢印のアイコン)で、表示中の機器の分をまとめて開閉できます。1つでも開いていればすべて閉じ、すべて閉じていればすべて開きます(開閉の状態は次に表示したときも保たれます)。
- **機器外観図のレイアウト**: 機器の右上の鉛筆のボタンで、その機器のポートの並べ方を変更できます(ユーザーの役割で「マップの作成と変更」が許可されていて、そのホストへの書き込み権限があるユーザーのみ)。
  編集画面の上には、保存したときの表示がそのまま出ます。レイアウトがまだない機器では、今の表示と同じ並べ方で始まります。
  ポートは、名前の先頭が同じもの(`Gi1/0/`、`Te1/1/` など)ごとのグループで並びます。並べ替えは、この表示の中で行います。
  - **ポートをドラッグ**: そのポートからグループの最後までのポートを、別のグループの左右へ移動します。移動したポートは独立したグループになります。同じ名前で番号が続くグループの隣に置くと、そのグループに入ります。
  - **グループ名をドラッグ**: グループを、別のグループの左右へ移動します。
  - **ポートをクリック**: そのポートを非表示にするか、そこから新しいグループに分けます(分けたグループは「前のグループと結合」で戻せます)。
  - **グループをクリック**: 表示の下の設定が、そのグループだけの設定になります(「対象」の「すべてのグループ」で戻ります)。

  表示の下の設定は、「対象」に出ている範囲(すべてのグループ、または選んだグループ)に適用します。
  - **段**: ポートの並べ方(2段で交互、2段で前半が上、1段)。
  - **Nポートごとに隙間**: 何ポートごとに隙間を空けるか。
  - **筐体**: すべてのグループが対象のときは、スタックや、スロットのあるシャーシ型の機器で、1つの筐体にまとめるか、スタックメンバーまたはスロット(ポート名の最初の番号。`Gi2/0/1` なら 2)ごとに筐体を分けるかを選びます。分けたときは、1台分の並べ方をすべてのメンバーに使うので、台数の違うスタックにも同じレイアウトを使えます。グループを選んでいるときは、「このグループから新しい筐体にする」を選べます。
  - **ラベル**: 選んだグループの名前(グループを選んでいるときだけ)。

  スタックメンバーまたはスロットごとに筐体を分けているときは、同じメンバーの中で動かすと、すべてのメンバーが同じように並び替わります。別のメンバーやスロットのグループの上で離すと、つかんだグループやポートだけがそこへ移動し、それ以降はメンバーごとに並べ方を持ちます。
  「型番 … に保存」は同じ型番のすべての機器に、「このホストだけに保存」はその機器だけに適用します(ホストのレイアウトが優先です)。「このレイアウトを削除」で、自動の並べ方に戻ります。
  レイアウトにないポート(増設したモジュールのポートなど)は、自動の並べ方で続けて表示します。レイアウトは、すべてのユーザーの機器外観図とダッシュボードウィジェットに反映されます。
- **ポート管理表**: 「詳細」の列に、LAG、半二重(half)、STPでブロックしているポート、PoEの給電(Ciscoでは電力も)、光トランシーバーの受信レベル(dBm)を表示します。
- **ポート管理表**: CSVの出力と、以前のCSVとの比較(「CSV」ボタンのメニュー)は、LinkLens Proの機能です。
- **マップ**: 線の色は使用率、太さは速度を表し、点線は障害またはダウン、流れるアニメーションは通信の向きを示します。
  機器の枠の色は、Zabbixの障害の深刻度です。機器を右クリックすると、Zabbixのホストメニューが開きます。
  機器にカーソルを合わせると詳細が表示され、クリックするとその表示が開いたままになり、文字を選択してコピーできます(ほかの場所をクリックするか、Escキーで閉じます)。開いた詳細の「機器外観図を開く」ボタンか、機器のダブルクリックで、その機器の外観図に移動します(リンクを設定した機器は「リンクを開く」。機器のリンクのバッジとエリアの見出しは、クリックでそのまま開きます)。
  - **表示メニュー**: ポート名、通信量のラベル、MACアドレス表から推定した機器(LLDPを送らない機器)の表示を切り替えます。
  - **VLAN表示**: VLANを選ぶと、そのVLANが通る機器と線だけを表示し、両端の設定が食い違う線をオレンジの破線で示します。
  - **L3表示**: ルーター・L3スイッチのIPアドレスから、サブネットとそのつながりを描きます。OSPF / BGP の隣接は点線で示し、
    セッションが確立していない隣接は赤で表示します。
- **検索**: MACアドレス(一部でも可)、IPアドレス、ホスト名を入力すると、その機器がつながっているスイッチのポートを表示します。
  MACアドレス表とARP表から探し、アドレスの数が最も少ないポート(機器に最も近いポート)を表示します。同じMACアドレスを検出したほかのポート(スイッチ間のポートなど)は、「他のポート」の列に表示します。
  LLDP / CDP を送る機器は、その機器を対向機器として検出したポートも表示します。システム名(一部でも可)、管理アドレス、シャーシID(MACアドレス)で探せます。Zabbixに未登録の機器も探せます。
  - **2つのアドレス間の経路**: 送信元と宛先のIPv4アドレスを入力すると、各ルーターの経路表をたどって、通る機器、ネクストホップ、経路、プロトコルを順に表示します。
    経路表を取得していない機器に着いたところで、追跡を止めます。
  - **位置の履歴**: LinkLens Proの機能です。
  - **Zabbix未登録のネットワーク機器**: LLDP / CDP で見つかった、Zabbixに未登録の機器のうち、スイッチまたはルーターの機能を持つものを表示します(管理アドレスがわかるものだけ)。
    選んで「Zabbixに追加」を押すと、見つけたスイッチと同じテンプレート・ホストグループ・プロキシで、ステータスが「無効」のホストとして登録します(ユーザーの種類が「Admin」または「特権管理者」で、**データ収集 > ホスト** を使えるユーザーのみ。「[Zabbix未登録のネットワーク機器の追加](#zabbix未登録のネットワーク機器の追加)」を参照)。
- **変更履歴・未使用ポート**: LinkLens Proの機能です。
- マップに一度に読み込めるのは、最大1,000ホスト・約20,000ポートです。これを超える場合は、ホストグループで絞り込んでください。

### マップの編集

「編集する」を押すと、編集モードになります(ユーザーの役割で「マップの作成と変更」が許可されているユーザーのみ)。

- 機器(ファイアウォール、回線なども)の追加、線の追加と曲げ、エリアとメモ、背景画像、別のレイアウトやURLへのリンク、自動配置、画像としての保存ができます。
- 自動配置(階層)では、コアにつながるルーター・ファイアウォール・インターネット(アイコンで判断)を、コアの上(左から右では左)に置きます。その先にスイッチなどがつながっている場合は除きます。機器のアイコンをルーターやファイアウォールに変えてから自動で並べ直すと、上に移せます。
- Shiftを押しながら機器をクリックすると、複数の機器を選択できます。選択した機器は、ドラッグや矢印キーでまとめて移動し、Deleteでまとめて削除(LLDPで検出した機器は非表示)できます。
- LLDPで検出した機器も、名前やアイコンの変更、非表示ができます。手動で引いた線は、ポートに紐付けると、ポートの状態と通信量が表示されます。
- 線は、曲線(まっすぐ、または真ん中のつまみをドラッグして曲げる)か、直角(縦と横の線で折れる)にできます。線を選んで「線の形」で選びます。編集バーの「線を直角にする」をオンにすると、形を選んでいない線がすべて直角になります。
  直角の線は、つまみをドラッグすると折れる位置が動きます。「まっすぐにする」で直線に戻ります。Zabbixマップの生成では、Zabbixのマップが曲がった線を描けないため直線になります。
- レイアウトは名前を付けて保存でき、すべてのユーザーが閲覧できます。上書きと削除ができるのは、作成者と特権管理者だけです。
- 参照権限のないホストの情報は、そのユーザーには送られません。メモやエリア名はすべてのユーザーに表示されるので、機密情報は書かないでください。
- draw.io形式・Excelブックでの書き出し、Zabbixマップ生成と、JSONでの書き出し・読み込み(「書き出し」メニュー)は、LinkLens Proの機能です。

## 大規模な環境

### 設定キャッシュ(CacheSize)の変更

LinkLensは、ポート1つあたり約16KBの設定キャッシュを使います(Zabbixの既定のサイズは32MB)。設定キャッシュが不足するとZabbixサーバーが停止するので、
監視するポートの合計に合わせて増やしてください。

| 監視するポートの合計 | LinkLensの使用量 |
|---|---|
| 960(48ポート × 20台) | 約15MB |
| 4,800(48ポート × 100台) | 約77MB |
| 2,304ポートの機器1台 | 約37MB |

- 目安は、「現在の使用量 + 16KB × 追加するポート数」の2倍程度です。
- 設定は、`/etc/zabbix/zabbix_server.conf` で `CacheSize=128M` のように指定します(Dockerの場合は環境変数 `ZBX_CACHESIZE`)。変更後は、Zabbixサーバーを再起動してください。
  プロキシ経由で監視している場合は、プロキシの `CacheSize` も増やします。
- 使用状況は、内部アイテム `zabbix[rcache,buffer,pused]` で確認できます(使用率70%未満が目安です)。

## 制限事項

- LLDPやCDPを送らない機器は、対向機器として表示されません。MACアドレス表から推定して表示できますが、推定できるのは、取得した時点で通信していた機器だけです。
  Cisco IOS / IOS XE のMACアドレス表は、「[Cisco IOS / IOS XE のMACアドレス表](#cisco-ios--ios-xe-のmacアドレス表)」の設定をした場合にだけ取得します。
- VLANの情報は、Q-BRIDGE-MIB と、Ciscoの CISCO-VTP-MIB / CISCO-VLAN-MEMBERSHIP-MIB から読み取ります。どちらも返さない機器では、VLANの情報は表示されません。
  Juniper(Junos)では、PVIDだけを表示します。
- 機器外観図は、機器がSNMPで返すポートを並べた模式図です。並べ方は「機器外観図のレイアウト」で変更できますが、RJ45とSFPなどの形の違いは表していません。
  RJ45とSFPのどちらかを選んで使うコンボポートは、機器が1つのポートとして返すため、1つのポートとして表示します。
  ヤマハ RTX の LAN1 のように、内蔵のスイッチングハブ全体が1つのインターフェースになっているポートは、ハブのポートごとに「LAN1.1」「LAN1.2」…として機器外観図と接続一覧に表示し、ポート数もハブのポートごとに数えます(ヤマハ独自のMIBから取得)。
  ハブのポートごとにわかるのはリンクの状態だけで、トラフィック、使用率、ポート管理表の行は、インターフェース(LAN1)単位です。
- トランシーバーの印(水色のひし形)が付くのは、機器がトランシーバーの種別(ENTITY-MIB、H3C / HPE Comware は HH3C-TRANSCEIVER-INFO-MIB)、光コネクターの種類(MAU-MIB)、光レベルのいずれかを返すポートだけです。
  印のないポートがRJ45とは限りません(空いているSFPスロットや、これらを返さない機器のポート)。機器によっては、空いているSFPスロットにも印が付きます。
- ポートの詳細は、機器が返すものだけを表示します。PoEの電力(W)を表示できるのはCiscoだけです。Cisco(PVST+)のSTPの状態は、VLAN 1 のものです。
  光レベルは、ENTITY-SENSOR-MIB(Cisco、Arista など)、JUNIPER-DOM-MIB、HP-ICF-TRANSCEIVER-MIB を返す機器で表示します。
- 型番は、ENTITY-MIB の筐体(entPhysicalModelName)から読み取ります。返さない機器では、メーカー独自のMIB(Juniper、TP-Link、Zyxel)か、sysDescr の先頭などに型番があれば、それを表示します(Arista、Dell、Edgecore、MikroTik、NEC QX、ヤマハ、APRESIA、バッファロー など)。Allied Telesis(AlliedWare Plus)は、ENTITY-MIB の本体または筐体の名前(entPhysicalName)から読み取ります。
  どちらからも読み取れない機器では、型番は表示されません。型番は1時間ごとに取得するため、テンプレートをリンクしてから表示されるまで最大1時間かかります。
- 検索の対象は、Zabbixで監視しているスイッチのMACアドレス表とLLDP / CDP の対向機器、ルーター・L3スイッチのARP表です。1つのポートのMACアドレスは64個まで記録します。
  65個以上あるポート(スイッチ間のポートなど)は件数だけを記録するため、そのポートでは見つかりません。
  Huawei(VRP)で Q-BRIDGE-MIB と BRIDGE-MIB のどちらもMACアドレス表を返さない機器では、HUAWEI-L2MAM-MIB から読み取ります。
  Allied Telesis(AlliedWare Plus)がリンクアグリゲーションで学習したMACアドレスは、その機器のリンクアグリゲーションが1つのときに、そのリンクアグリゲーションのものとして記録します。
  マップに1台ずつ表示するのは、1つのポートに8台までです。
- 経路の追跡、OSPF / BGP の隣接は、IPv4だけに対応しています。既定のVRF以外の経路は、多くの機器で取得できません。
  経路数が `{$LINKLENS.ROUTE.MAX}` を超える機器の経路表は読まないため、その機器を通る経路は、その機器で追跡が止まります。
- Zabbix未登録のネットワーク機器の一覧は、500件までです。
- Zabbixの `walk[]` は、機器が1つのOIDでもエラーを返すと、アイテム全体が取得不可になります。その場合は、アイテム「LinkLens: SNMP walk」のエラーを確認してください。
- Zabbixの `walk[]` のタイムアウトは、1回の応答ごとではなく、walk全体にかかります。アイテムが `only partial data received ... timed out` で
  取得不可になる場合は、「[取得のタイムアウト](#取得のタイムアウト)」を参照してください。
- 64ビットのカウンターを返さない機器のポートでは、32ビットのカウンターを使います。1Gbpsでは約34秒でカウンターが一周するので、そのホストでは取得間隔を `30s` 以下にしてください。
- Zabbixに登録されていない同じ機器がLLDPとCDPの両方で見つかると、2台として表示されることがあります。
- LLDPの隣接情報を独自のMIBでしか返さない機器(Nokia SR OS など)や、ローカルポートの番号を返さない機器(MikroTik RouterOS 7 など)では、隣接機器が表示されません。

## 不具合の報告

GitHubでIssueを作成し、テンプレート「機器の情報が正しく表示されない」を選んでください。Issueには、機器が返したSNMPの値を添付してください。
脆弱性は公開のIssueにせず、[SECURITY.md](../SECURITY.md) に書かれた方法で報告してください。

### SNMPの値の取得

`cli/linklens_snmpdump.sh` で、LinkLensが読み取るすべての値と、機器のメーカー独自のMIB、RFC 1213 の経路表(ipRouteTable)を1回で取得します。

1. Zabbixが機器を監視している場所(Zabbixサーバー、プロキシ経由の場合はプロキシ)に、`cli/linklens_snmpdump.sh` をコピーします。
   Net-SNMP の `snmpbulkwalk`(RHEL系では `net-snmp-utils`、Debian / Ubuntu では `snmp` のパッケージ)が必要です。
   Zabbixの公式Dockerイメージには入っていないので、Dockerのホストで実行してください。
2. SNMPのオプションと機器のアドレスを指定して実行します。オプションは `snmpwalk` と同じで、Zabbixのホストに設定した値を指定します。

   ```bash
   sh linklens_snmpdump.sh -v2c -c public 192.0.2.10
   sh linklens_snmpdump.sh -v3 -l authPriv -u zabbix -a SHA -A 認証パスフレーズ -x AES -X 暗号化パスフレーズ 192.0.2.10
   ```

3. 実行中は、何番目の表を読み取っているかと、経過秒数・読み取った行数が表示されます。数分かかることがあります。
   終わると、作成したファイルの行数と所要時間が表示されます。

   ```text
   [24/67] 1.3.6.1.2.1.31.1.1.1  (9 s)  11000 lines
   linklens-walk.txt (60403 lines, 15 s)
   ```

4. 実行したディレクトリに作成された `linklens-walk.txt` を添付します。

機器が応答しないときは「機器が応答しません。アドレスとSNMPの設定を確認してください」と表示され、ファイルは作成されません。

1つの表は60秒または20000行、全体は5分で読み取りを止めます。止めた表はファイルに書かれ、終了時の表示にも件数が出ます(`1 stopped` など)。
応答の遅い機器でこれらの上限に達したときは、環境変数で上限を変えて実行してください。

| 環境変数 | 既定値 | 内容 |
|---|---|---|
| `LINKLENS_DUMP_SUBTREE_TIME` | `60` | 1つの表を読み取る秒数の上限 |
| `LINKLENS_DUMP_TIME` | `300` | 全体の秒数の上限。超えると、残りの表は読み取らない |
| `LINKLENS_DUMP_MAX` | `20000` | 1つの表の行数の上限 |
| `LINKLENS_DUMP_OUT` | `linklens-walk.txt` | 作成するファイル |

```bash
LINKLENS_DUMP_SUBTREE_TIME=300 LINKLENS_DUMP_TIME=1800 sh linklens_snmpdump.sh -v2c -c public 192.0.2.10
```

Issueは公開されます。ホスト名、IPアドレス、MACアドレスを伏せる場合は、同じ値を、どのファイルでも同じ文字列に置き換えてください
(OID、型、`Hex-STRING:` の値のバイト数は変えないでください)。
