# LinkLens ガイド

**日本語** | [English](guide.en.md)

[README](../README.md) では省いた、詳しい手順と設定をまとめています。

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
  Cisco機器では、CDP(CISCO-CDP-MIB)の隣接情報も読み取ります。LLDPの情報を独自のMIBでしか返さない機器には対応していません。
- **SNMP**: v2c または v3。v1 では、ホストのマクロを設定する必要があります(「[SNMPv1](#snmpv1非推奨)」を参照)。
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

`install.sh` に特権管理者のAPIトークンを渡すと、この手順も自動で行います(python3 が必要です)。

```bash
read -rs ZABBIX_TOKEN && export ZABBIX_URL=https://zabbix.example.com/ ZABBIX_TOKEN
sudo --preserve-env=ZABBIX_URL,ZABBIX_TOKEN ./install.sh
```

### 5. テンプレートの取り込み

**データ収集 > テンプレート** で「インポート」を押し、`template/linklens_lldp_snmp.yaml` を取り込みます。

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
- テンプレートが更新された場合は、もう一度取り込んでください(手順5)。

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

マップのレイアウトは、`layout_<hash>.php` という名前のファイルに保存されます。保存先は `manifest.json` の `config.layout_dir` で指定し、
空の場合は `modules/LinkLens/data/` になります。保存先は、Webの公開ディレクトリの外(`/var/lib/zabbix-linklens` など)にしてください。
ファイルの先頭にはPHPのガード行がありますが、Webサーバーが .php ファイルをPHPとして実行しない設定の場合は、ログインせずにファイルを読めてしまいます。

### テンプレートのマクロ

| マクロ | 既定値 | 内容 |
|---|---|---|
| `{$LINKLENS.INTERVAL}` | `1m` | 取得間隔。機器の負荷が気になる場合は長くする |
| `{$LINKLENS.HISTORY}` | `90d` | ポート・隣接情報の履歴(配線変更のログ)の保持期間 |
| `{$LINKLENS.IFTYPE.MATCHES}` | `^(6\|62\|69\|117)$` | 物理ポートとみなす ifType |
| `{$LINKLENS.IFNAME.NOT_MATCHES}` | `^(Vl\|Vlan\|…)` | 除外する ifName |
| `{$LINKLENS.LLDPV2.OID}` | `1.3.111.2.802.1.1.13.1` | SNMPv1 のホストでは `1.3.6.1.2.1.1.5` にする |
| `{$LINKLENS.LLDP.LOCALPORT.MODE}` | `auto` | LLDPのポート番号とインターフェースの対応付けの方法。「LLDP未対応付け」が表示される場合は `name` か `ifindex` にする |
| `{$LINKLENS.LINKDOWN.ENABLED}` | `1` | リンクダウンのトリガー(`{$LINKLENS.LINKDOWN.ENABLED:"Gi1/0/5"}=0` で、ポートごとに無効にできる) |
| `{$LINKLENS.NBRCHANGE.ENABLED}` | `1` | 配線変更(LLDP neighbor changed)のトリガー |
| `{$LINKLENS.UTIL.WARN}` | `80` | 使用率の警告のしきい値(%) |
| `{$LINKLENS.UNUSED.BPS}` / `{$LINKLENS.UNUSED.HISTORY}` | `10000` / `400d` | 通信ありとみなす受信量(bps)と、ポートが使われた日の記録の保持期間。未使用ポートの棚卸し(Pro)で使う |
| `{$LINKLENS.MAC.INTERVAL}` / `{$LINKLENS.MAC.HISTORY}` | `10m` / `7d` | MACアドレス表・ARP表・IPアドレスの取得間隔と保持期間 |

正規表現のマクロには、バックスラッシュと引用符を使わないでください。

### SNMPv3

機器のSNMPv3のビューに、LLDP-MIB(`1.0.8802.1.1.2`)または LLDP-V2-MIB(`1.3.111.2.802.1.1.13`)と `1.3.6.1.2.1` を含めてください
(CiscoのCDPを使う場合は `1.3.6.1.4.1.9.9.23` も含めます)。含めないと、ポートは表示されても、隣接機器が表示されません。次は Cisco IOS の例です。

```
snmp-server view LINKLENS iso included
snmp-server group LINKLENS-G v3 priv read LINKLENS
snmp-server user zabbix LINKLENS-G v3 auth sha <認証パスフレーズ> priv aes 128 <暗号化パスフレーズ>
```

### SNMPv1(非推奨)

ホストのマクロ `{$LINKLENS.LLDPV2.OID}` を `1.3.6.1.2.1.1.5` にしてください。設定しないと、SNMP walk のアイテムが
「noSuchName」のエラーで取得不可になります。

- v1 では、LLDP-V2-MIB にしか対応していない機器の隣接情報は表示されません。
- 64ビットのカウンターを取得できない場合は、32ビットのカウンターを使います。1Gbpsでは約34秒でカウンターが一周するので、取得間隔を `30s` 以下にしてください。

## CLI

CLIを使うと、ポート管理表のCSVをcronなどで定期的に保存できます。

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
   python3 /opt/linklens/linklens_cli.py csv -g "Network/Access" -o ports.csv          # ポート管理表のCSV
   python3 /opt/linklens/linklens_cli.py snapshot -g "Network/Access" -d ./snapshots   # 日時付きのCSVを保存
   ```

5. 定期的に実行する場合は、cronの設定例をコピーし、URL、トークン、ホストグループを書き換えます。設定例ではユーザー `zabbix` で実行するため、
   保存先のディレクトリとログファイルを、`zabbix` が書き込める状態で作成します。

   ```bash
   sudo cp cli/linklens.cron.example /etc/cron.d/linklens && sudo chmod 600 /etc/cron.d/linklens   # トークンを書き込むので 600
   sudo install -d -o zabbix /var/lib/linklens/snapshots
   sudo install -o zabbix -m 640 /dev/null /var/log/linklens.log
   ```

- APIトークンのユーザーには、対象のホストの参照権限だけを与えてください。
- APIトークンは `--token` ではなく環境変数で渡してください(`--token` は他のユーザーから `ps` で見えます)。
- CSVの見出しの言語は `--lang ja` などで指定します(指定しない場合は、環境変数 `LINKLENS_LANG`、`LANG` の順に参照します)。
- `maps`、`diff`、`history`、`unused`、`work`、`--servers` はLinkLens Proの機能です。

## 画面の使い方

**監視データ > ポートマップ** で、ホストグループとホストを選んで表示します。

- **機器外観図**: ポートの色は使用率(緑が0%、赤が100%)を表し、灰色はダウンしているポートです。青い点はLLDPの隣接機器があること、赤い枠はリンクダウンの障害を示します。
- **マップ**: 線の色は使用率、太さは速度を表し、点線は障害またはダウン、流れるアニメーションは通信の向きを示します。
  機器の枠の色は、Zabbixの障害の深刻度です。機器を右クリックすると、Zabbixのホストメニューが開きます。
  - **表示メニュー**: ポート名、通信量のラベル、MACアドレス表から推定した機器(LLDPを送らない機器)の表示を切り替えます。
  - **VLAN表示**: VLANを選ぶと、そのVLANが通る機器と線だけを表示し、両端の設定が食い違う線をオレンジの破線で示します。
  - **L3表示**: ルーター・L3スイッチのIPアドレスから、サブネットとそのつながりを描きます(経路表は読みません)。
- **変更履歴・未使用ポート**: LinkLens Proの機能です。
- マップに一度に読み込めるのは、最大1,000ホスト・約20,000ポートです。これを超える場合は、ホストグループで絞り込んでください。

### マップの編集

「編集する」を押すと、編集モードになります(ユーザーの役割で「マップの作成と変更」が許可されているユーザーのみ)。

- 機器(ファイアウォール、回線なども)の追加、線の追加と曲げ、エリアとメモ、背景画像、別のレイアウトやURLへのリンク、自動配置、画像としての保存ができます。
- LLDPで検出した機器も、名前やアイコンの変更、非表示ができます。手動で引いた線は、ポートに紐付けると、ポートの状態と通信量が表示されます。
- レイアウトは名前を付けて保存でき、すべてのユーザーが閲覧できます。上書きと削除ができるのは、作成者と特権管理者だけです。
- 参照権限のないホストの情報は、そのユーザーには送られません。メモやエリア名はすべてのユーザーに表示されるので、機密情報は書かないでください。
- JSONでの書き出し・読み込みは、LinkLens Proの機能です。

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

- LLDPやCDPを送らない機器は、対向機器として表示されません。MACアドレス表から推定して表示できますが、Cisco IOS(Catalyst)など、
  MACアドレス表をSNMPで返さない機器では推定できません。また、推定できるのは、取得した時点で通信していた機器だけです。
- VLANの情報は Q-BRIDGE-MIB から読み取ります。Q-BRIDGE-MIB を返さない機器(Cisco IOS の多くの機種など)では、VLANの情報は表示されません。
- Zabbixの `walk[]` は、機器が1つのOIDでもエラーを返すと、アイテム全体が取得不可になります。その場合は、アイテム「LinkLens: SNMP walk」のエラーを確認してください。
- Zabbixに登録されていない同じ機器がLLDPとCDPの両方で見つかると、2台として表示されることがあります。
- LLDPの隣接情報を独自のMIBでしか返さない機器(Nokia SR OS など)や、ローカルポートの番号を返さない機器(MikroTik RouterOS 7 など)では、隣接機器が表示されません。

## 不具合の報告

GitHubでIssueを作成し、テンプレート「機器の情報が正しく表示されない」を選んでください。Issueには、機器が返したSNMPの値を添付してください。
Zabbixサーバー(プロキシ経由の場合はプロキシ)で次のコマンドを実行すると、`linklens-walk.txt` が作成されます
(`snmpwalk` は、RHEL系では `net-snmp-utils`、Debian / Ubuntu では `snmp` のパッケージに含まれています)。

```bash
TARGET=192.0.2.10               # 機器のIPアドレス
SNMP="-v2c -c public"           # SNMPv3 の例: SNMP="-v3 -l authPriv -u zabbix -a SHA -A 認証パスフレーズ -x AES -X 暗号化パスフレーズ"
for oid in 1.3.6.1.2.1.1 1.3.6.1.2.1.2.2 1.3.6.1.2.1.31.1.1 \
           1.0.8802.1.1.2.1 1.3.111.2.802.1.1.13.1 1.3.6.1.4.1.9.9.23.1.2.1 \
           1.3.6.1.2.1.17.1.4 1.3.6.1.2.1.17.7.1.4.3 1.3.6.1.2.1.17.7.1.4.5; do
  echo "# $oid"
  snmpwalk $SNMP -m "" -On -Oe "$TARGET" "$oid"
done > linklens-walk.txt 2>&1
```

Issueは公開されます。ホスト名やIPアドレスを伏せる場合は、同じ値は、どのファイルでも同じ文字列に置き換えてください
(OID、型、`Hex-STRING:` の値のバイト数は変えないでください)。

## 開発者向け

Issueとプルリクエストの扱いは [CONTRIBUTING.md](../CONTRIBUTING.md)、脆弱性の報告は [SECURITY.md](../SECURITY.md) を参照してください。
テストの実行やテンプレートの生成の前に、`npm install --no-save acorn` と `pip install pyyaml` を実行してください。

```bash
node tests/test_normalize.js && node tests/test_ports_part.js && node tests/test_fdb_arp.js   # テンプレートの前処理のテスト
python3 tests/mock_env.py                                  # 模擬のZabbix APIで、前処理からCSV出力までを通しでテスト
python3 tools/build_template.py                            # template/src/*.js を変更したら、テンプレートを生成し直す
python3 tools/build_i18n.py && python3 tools/check_i18n.py # 翻訳(tools/i18n/<言語>.json)の検査とカタログの生成
```

画面のテストは、模擬のデータを表示するデモ画面をChromiumで操作します。先に `pip install playwright` と
`playwright install chromium` を実行してください。

```bash
python3 tests/build_demo.py          # デモ画面を作る
python3 tests/test_editor.py         # マップの編集
python3 tests/test_map_features.py   # マップの表示(VLAN表示、L3表示、障害、レイアウト間のリンクなど)
python3 tests/test_i18n.py           # 表示言語
python3 tests/test_edition.py        # 無料版とPro版の表示の違い
```

実際のZabbixでの動作は、[Dockerのデモ環境](../demo/README.md)で確認できます。

これらのテストは、pushのたびにGitHub Actionsで実行しています([.github/workflows/tests.yml](../.github/workflows/tests.yml))。
あわせて、モジュールのPHPの構文をPHP 8.0と8.4で検査し、Zabbix 7.0と8.0のデモ環境を起動して、
テンプレートの取り込みからデータの収集までが完了することと、CLIとモジュールが同じポートを返すことを確認しています。
