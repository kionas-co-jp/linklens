#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Kionas Inc.
# LinkLens for Zabbix: installs the frontend module (docs/guide.md / docs/guide.en.md: "インストール" / "Installation").
#
#   sudo ./install.sh                 finds the Zabbix frontend: installed from packages / source, or the official
#                                     Docker image (zabbix/zabbix-web-*) of a running container
#   sudo ./install.sh --help          options
#
# Zabbix from packages / source: copies module/LinkLens into <frontend>/modules/, creates the layout directory
# (/var/lib/zabbix-linklens, config.layout_dir) for the web server user, sets the SELinux label.
# Docker: copies the module to the host (/opt/linklens/), creates the layout directory for the user of the image,
# writes docker-compose.override.yml next to the compose file of the container (a file of the user is never changed,
# one written by this script gets new mounts appended) and recreates the web container, if the compose file still gives
# the configuration it runs with. An update keeps the layouts, the layout directory setting and the mounts.
# With ZABBIX_URL and ZABBIX_TOKEN (Super admin) in the environment, the module is also registered and enabled, and the
# template is imported, or updated when Zabbix has an older version (nothing deleted, its macros kept, a backup first).
#
#   sudo ./install.sh --external-scripts DIR
#                                     on the Zabbix server (and each proxy): only copies the external check of the
#                                     template (template/externalscripts/: the MAC address table of Cisco IOS, read
#                                     VLAN by VLAN) into its ExternalScripts directory
set -eu

HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
DEFAULT_LAYOUT_DIR=/var/lib/zabbix-linklens
DEFAULT_HOST_DIR=/opt/linklens
SELINUX_TYPE=httpd_sys_rw_content_t

MODE=auto FRONTEND='' CONTAINER='' LAYOUT_DIR='' HOST_DIR='' WEB_USER='' YES=0 DRY=0 INSECURE=0 EXT_DIR=''
# the previous version of a module is copied to a directory made by mktemp (BACKUP_TEMPLATE): /var/tmp is writable by
# every user, and a name another user could know before (a symbolic link put there) must not be written to as root
BACKUP_TEMPLATE=/var/tmp/linklens-backup-$(date +%Y%m%d-%H%M%S)-XXXXXX
BACKUP_DIR=''
STAGING='' REPLACING='' RETIRED=''
TEMPLATE_DONE=''  # 1 when the template was imported, updated or found up to date by the API (or a reason shown)
PENDING=0  # Docker: 1 while the web container still has to be recreated with the mounts (by the user)
MARKER='# LinkLens (written by install.sh)'

JA=0
case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in ja*) JA=1 ;; esac

m() { if [ "$JA" = 1 ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi; }
info() { printf '==> '; m "$@"; }
note() { printf '    '; m "$@"; }
warn() { printf 'WARNING: ' >&2; m "$@" >&2; }
die() { printf 'ERROR: ' >&2; m "$@" >&2; exit 1; }
run() { if [ "$DRY" = 1 ]; then echo "    + $*"; else "$@"; fi; }
confirm() {
    [ "$YES" = 1 ] || [ "$DRY" = 1 ] && return 0
    [ -t 0 ] || die "確認が必要です。-y を付けて実行してください: $1" "confirmation needed, run with -y: $2"
    printf '%s [y/N] ' "$(m "$1" "$2")"
    read -r answer
    case "$answer" in y | Y | yes | YES) return 0 ;; esac
    return 1
}

usage() {
    if [ "$JA" = 1 ]; then cat <<'EOF'
使い方: sudo ./install.sh [オプション]

Zabbixのフロントエンドを探して、LinkLensのモジュールをインストール(更新)します。
  パッケージ・ソースのZabbix: <フロントエンド>/modules/ にコピーし、レイアウトの保存先を作ります。
  Docker公式イメージ: モジュールをホストに置き、docker-compose.override.yml でWebコンテナにマウントします。

  --frontend DIR      パッケージ・ソースのZabbix: zabbix.php があるディレクトリ(自動で見つからないとき)
  --docker            Dockerのコンテナにインストールする(パッケージ版も見つかったとき)
  --container NAME    Webコンテナの名前(Webコンテナが複数あるとき。--docker も兼ねます)
  --layout-dir DIR    レイアウトの保存先(新規の既定: /var/lib/zabbix-linklens。更新では今の設定のまま)
  --host-dir DIR      Docker: モジュールを置くホストのディレクトリ(既定: /opt/linklens)
  --web-user U[:G]    Webサーバーの実行ユーザー(パッケージ版: ユーザー名、Docker: uid:gid。自動で見つからないとき)
  --insecure          モジュール登録のAPI呼び出しで、TLS証明書を検証しない(自己署名証明書)
  --external-scripts DIR
                      Zabbixサーバー(と各プロキシ)で実行: テンプレートの外部チェック(Cisco IOSのVLAN別
                      MACアドレス表)を ExternalScripts のディレクトリにコピーするだけ。モジュールには触れません
                      (既定のディレクトリ: /usr/lib/zabbix/externalscripts)
  -y, --yes           確認なしで進める
  -n, --dry-run       実行する内容を表示するだけ
  -h, --help          このヘルプ

環境変数 ZABBIX_URL と ZABBIX_TOKEN(Super adminのAPIトークン)があれば、モジュールの登録と有効化もします。
テンプレートもインポートし、古い版があれば更新します(削除はしません。テンプレートのマクロとその値は
そのまま残し、更新前のテンプレートを /var/tmp に書き出します。名前を変えたテンプレートは更新しません)。
ない場合は、管理 > 一般設定 > モジュール の「ディレクトリスキャン」で登録して有効にし、
データ収集 > テンプレート の「インポート」でテンプレートを取り込んでください。
EOF
    else cat <<'EOF'
Usage: sudo ./install.sh [options]

Finds the Zabbix frontend and installs (or updates) the LinkLens module.
  Zabbix from packages / source: copied into <frontend>/modules/, with a directory for the map layouts.
  Official Docker images: kept on the host, mounted into the web container by docker-compose.override.yml.

  --frontend DIR      Zabbix from packages / source: the directory of zabbix.php (when it is not found)
  --docker            install into the Docker container (when a package installation is found too)
  --container NAME    the web container (when there are several; implies --docker)
  --layout-dir DIR    layout directory (new installation: /var/lib/zabbix-linklens; an update keeps the setting)
  --host-dir DIR      Docker: host directory of the module (default: /opt/linklens)
  --web-user U[:G]    web server user (packages: user name, Docker: uid:gid; when it is not found)
  --insecure          do not verify the TLS certificate in the API calls of the module registration
  --external-scripts DIR
                      on the Zabbix server (and each proxy): only copies the external check of the template (the
                      MAC address table of Cisco IOS, read VLAN by VLAN) into the ExternalScripts directory; the
                      module is not touched (default directory: /usr/lib/zabbix/externalscripts)
  -y, --yes           do not ask
  -n, --dry-run       only show what would be done
  -h, --help          this help

With ZABBIX_URL and ZABBIX_TOKEN (API token of a Super admin) in the environment, the module is also registered and
enabled, and the template is imported, or updated when Zabbix has an older version (nothing is deleted, the macros
of the template and their values stay, the template before the update is exported to /var/tmp; a renamed template
is not updated). Otherwise use Administration > General > Modules > Scan directory and enable it, and import the template in
Data collection > Templates > Import.
EOF
    fi
}

need_arg() { [ $# -ge 2 ] && [ -n "$2" ] || die "$1 に値を指定してください" "$1 needs a value"; }
while [ $# -gt 0 ]; do
    case "$1" in
        --frontend) need_arg "$@"; FRONTEND=$2; MODE=package; shift ;;
        --docker) MODE=docker ;;
        --container) need_arg "$@"; CONTAINER=$2; MODE=docker; shift ;;
        --layout-dir) need_arg "$@"; LAYOUT_DIR=$2; shift ;;
        --host-dir) need_arg "$@"; HOST_DIR=$2; shift ;;
        --web-user) need_arg "$@"; WEB_USER=$2; shift ;;
        --insecure) INSECURE=1 ;;
        --external-scripts) need_arg "$@"; EXT_DIR=$2; shift ;;
        -y | --yes) YES=1 ;;
        -n | --dry-run) DRY=1 ;;
        -h | --help) usage; exit 0 ;;
        *) usage >&2; die "不明なオプション: $1" "unknown option: $1" ;;
    esac
    shift
done

check_path() {  # absolute, and safe to write into manifest.json / YAML / sed
    case "$1" in
        /*) ;;
        *) die "絶対パスを指定してください: $1" "not an absolute path: $1" ;;
    esac
    # ("$" is a variable in a Compose file; a control character breaks manifest.json)
    case "$1" in
        *[\"\\\|:,\&\ \$\`\']* | *[[:cntrl:]]*)
            die "使えない文字(空白 \" \\ | : , & \$ \` ' 制御文字)を含むパスです: $1" \
                "path with a character not supported (space \" \\ | : , & \$ \` ' control characters): $1" ;;
    esac
}
[ -z "$LAYOUT_DIR" ] || check_path "$LAYOUT_DIR"
[ -z "$HOST_DIR" ] || check_path "$HOST_DIR"

# the module directories of this package: LinkLens, and LinkLensMapWidget in LinkLens Pro
[ -f "$HERE/module/LinkLens/manifest.json" ] ||
    die "$HERE/module/LinkLens がありません。展開したパッケージの中で実行してください" "$HERE/module/LinkLens not found: run this script in the extracted package"
SOURCES='LinkLens'
[ -f "$HERE/module/LinkLensMapWidget/manifest.json" ] && SOURCES='LinkLens LinkLensMapWidget'
manifest_value() { sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$1" | head -n 1; }
VERSION=$(manifest_value "$HERE/module/LinkLens/manifest.json" version)

cleanup() {  # on a failure while replacing a module: the previous version is put back (or how to do it is shown)
    status=$? restored=''
    dest=${REPLACING%%|*}
    if [ "$status" != 0 ] && [ -n "$RETIRED" ] && [ -d "$RETIRED" ] && [ ! -e "$dest" ]; then
        if [ -d "$STAGING/data" ] && [ ! -e "$RETIRED/data" ]; then mv "$STAGING/data" "$RETIRED/data" || true; fi
        mv "$RETIRED" "$dest" && restored=1 && rmdir "${RETIRED%/*}" 2>/dev/null || true
    fi
    [ -z "$STAGING" ] || rm -rf "$STAGING"
    if [ "$status" != 0 ] && [ -n "$REPLACING" ]; then
        if [ -n "$restored" ]; then
            warn "モジュールの入れ替えに失敗したため、以前の版に戻しました: $dest" "replacing the module failed: the previous version is back in $dest"
        else
            warn "モジュールの入れ替えの途中で失敗しました。以前の版に戻すには: rm -rf $dest && cp -Rp ${REPLACING#*|} $dest" \
                 "failed while replacing the module; to go back to the previous version: rm -rf $dest && cp -Rp ${REPLACING#*|} $dest"
        fi
    fi
}
trap cleanup EXIT
trap 'exit 1' INT TERM

# ---------------------------------------------------------------- common steps

# install_module NAME DEST LAYOUT_DIR LAYOUT_DEFAULT [inplace]: module/NAME -> DEST. config.layout_dir: LAYOUT_DIR if
# given, else that of the existing module, else LAYOUT_DEFAULT. Sets LAYOUT_SETTING.
# An existing DEST is first copied to the backup directory (a copy: the module stays as it is if anything fails), then
# replaced by renames in its own directory, keeping its data/ (layouts saved in the module). "inplace" (Docker: DEST is
# mounted into the container, and data/ is the mount point of the layouts there) replaces everything but data/ in DEST.
install_module() {
    name=$1 dest=$2 explicit=$3 default=$4 inplace=${5:-} parent=$(dirname "$2")
    [ ! -L "$dest" ] || die "$dest はシンボリックリンクです(リンク先: $(readlink "$dest"))。リンクを消すか、リンク先を更新してください" \
                            "$dest is a symbolic link (to $(readlink "$dest")): remove the link, or update its target yourself"
    old=''
    [ -f "$dest/manifest.json" ] && old=$(manifest_value "$dest/manifest.json" layout_dir)
    if [ -n "$explicit" ]; then LAYOUT_SETTING=$explicit
    elif [ -d "$dest" ]; then LAYOUT_SETTING=$old
    else LAYOUT_SETTING=$default
    fi
    case "$LAYOUT_SETTING" in  # the update keeps only data/ of the module directory
        "$dest/data" | "$dest/data/") ;;
        "$dest"/*) die "レイアウトの保存先 $LAYOUT_SETTING がモジュールのディレクトリの中にあるため、更新すると消えます。先に外へ移し、--layout-dir で指定してください" \
                       "the layout directory $LAYOUT_SETTING is inside the module directory and would be lost by the update: move it out first and give it with --layout-dir" ;;
    esac
    if [ "$name" = LinkLens ] && [ -d "$dest" ] && [ "$LAYOUT_SETTING" != "$old" ]; then
        from=${old:-$dest/data}
        if has_file "$from"/layout_* "$from"/panel_* "$from"/newmacs.php; then
            warn "保存済みのレイアウト(マップ、機器外観図)は $from にあります。新しい保存先 $LAYOUT_SETTING に移してください(所有者とSELinuxのラベルも)" \
                 "saved layouts (maps, front panels) are in $from: move them to the new layout directory $LAYOUT_SETTING (with owner and SELinux label)"
        fi
    fi
    if [ "$DRY" = 1 ]; then
        [ -d "$dest" ] && echo "    + cp -Rp $dest $BACKUP_TEMPLATE/$name"
        echo "    + cp -R $HERE/module/$name $dest (data/ stays)"
        [ "$name" = LinkLens ] && echo "    + manifest.json config.layout_dir = \"$LAYOUT_SETTING\""
        return 0
    fi
    mkdir -p "$parent"
    # same file system: the module is replaced by one rename. mktemp: a new directory of its own (mode 700 until the
    # chmod below), never one or a link that somebody else put there
    STAGING=$(mktemp -d "$parent/.$name.new.XXXXXX")
    cp -R "$HERE/module/$name/." "$STAGING"
    # data/ of the package holds only .htaccess; a checkout used by a frontend may hold its layouts too
    [ ! -d "$STAGING/data" ] || find "$STAGING/data" -mindepth 1 ! -name .htaccess -exec rm -rf {} +
    if [ "$name" = LinkLens ]; then
        sed "s|\"layout_dir\"[[:space:]]*:[[:space:]]*\"[^\"]*\"|\"layout_dir\": \"$LAYOUT_SETTING\"|" \
            "$STAGING/manifest.json" >"$STAGING/manifest.json.tmp"
        mv "$STAGING/manifest.json.tmp" "$STAGING/manifest.json"
        [ "$(manifest_value "$STAGING/manifest.json" layout_dir)" = "$LAYOUT_SETTING" ] ||
            die "manifest.json の layout_dir を設定できませんでした" "could not set layout_dir in manifest.json"
    fi
    chmod -R u=rwX,go=rX "$STAGING"
    if [ ! -d "$dest" ]; then
        mv "$STAGING" "$dest"
        STAGING=''
        return 0
    fi
    [ -n "$BACKUP_DIR" ] || BACKUP_DIR=$(mktemp -d "$BACKUP_TEMPLATE")  # one for the modules of this run, mode 700
    cp -Rp "$dest" "$BACKUP_DIR/$name"
    note "以前の版: $BACKUP_DIR/$name" "previous version: $BACKUP_DIR/$name"
    REPLACING="$dest|$BACKUP_DIR/$name"
    if [ "$inplace" = inplace ]; then
        rm -rf "$STAGING/data"
        find "$dest" -mindepth 1 -maxdepth 1 ! -name data -exec rm -rf {} +
        for f in "$STAGING"/* "$STAGING"/.[!.]*; do
            [ -e "$f" ] && mv "$f" "$dest/"
        done
        rm -rf "$STAGING"
    else
        RETIRED=$(mktemp -d "$parent/.$name.old.XXXXXX")/$name
        mv "$dest" "$RETIRED"
        if [ -d "$RETIRED/data" ]; then
            rm -rf "$STAGING/data"
            mv "$RETIRED/data" "$STAGING/data"
        fi
        mv "$STAGING" "$dest"
        STAGING=''
        rm -rf "${RETIRED%/*}"
    fi
    STAGING='' REPLACING='' RETIRED=''
}

has_file() {  # FILE...: one of them is there (a pattern that matches nothing is no file)
    for f in "$@"; do
        [ ! -e "$f" ] || return 0
    done
    return 1
}

# check_new_layout_dir DIR: a directory that becomes the layout directory is given to the web server user
# (prepare_layout_dir). One that exists must be empty or hold only what the module keeps there (the layouts of the maps
# and of the front panels, the new devices seen, their lock and temporary files): not a directory in use for something
# else, given by mistake (/var/lib/zabbix, /var/www), which would then be closed to its users. "DIR/": a symbolic link
# to a directory is looked into as well, since its target is what gets the new owner.
check_new_layout_dir() {
    [ -d "$1" ] || return 0
    other=$(find "$1/" -mindepth 1 -maxdepth 1 ! -name 'layout_*' ! -name 'panel_*' ! -name newmacs.php \
        ! -name .lock ! -name .newmacs.lock ! -name .htaccess ! -name '.tmp_*' | head -n 3)
    [ -z "$other" ] || die "$1 にはレイアウト以外のファイルがあります。レイアウトの保存先には、空のディレクトリか新しいディレクトリを指定してください(所有者とアクセス権を変更するため):
$other" "$1 holds other files than layouts: give an empty or a new directory as the layout directory (its owner and permissions are changed):
$other"
}

# prepare_layout_dir DIR OWNER(user:group or uid:gid): writable by the web server only
prepare_layout_dir() {
    run mkdir -p "$1"
    run chown "$2" "$1"
    run chmod 770 "$1"
}

selinux_on() { command -v getenforce >/dev/null 2>&1 && [ "$(getenforce 2>/dev/null)" != Disabled ]; }

selinux_label() {  # DIR: the web server may write it (persistent with semanage)
    if command -v semanage >/dev/null 2>&1; then
        run semanage fcontext -a -t "$SELINUX_TYPE" "$1(/.*)?" 2>/dev/null ||
            run semanage fcontext -m -t "$SELINUX_TYPE" "$1(/.*)?"
        run restorecon -R "$1"
    else
        run chcon -R -t "$SELINUX_TYPE" "$1"
        warn "semanage がないため、chcon でラベルを付けました(restorecon で戻ります)。policycoreutils-python-utils を入れて再実行すると固定されます" \
             "semanage not found: labelled with chcon, which restorecon undoes; install policycoreutils-python-utils and run again"
    fi
}

# setup_zabbix ID=RELATIVE_PATH...: by the API when ZABBIX_URL / ZABBIX_TOKEN are set, registers and enables the
# modules, and imports the template, or updates it when Zabbix has an older version or the same version without items
# of this package: nothing is deleted (items a new version no longer has stay, with their history), the macros of the
# template and their values stay (update_macros()), and the template as it was is exported to /var/tmp first. A renamed template or a newer
# one is not changed.
setup_zabbix() {
    if [ -z "${ZABBIX_URL:-}" ] || [ -z "${ZABBIX_TOKEN:-}" ]; then
        info "管理 > 一般設定 > モジュール で「ディレクトリスキャン」を押し、LinkLens を有効にしてください" \
             "Administration > General > Modules: Scan directory, then enable LinkLens"
        [ "$SOURCES" = LinkLens ] || note "ダッシュボードウィジェット LinkLens map も有効にしてください" "enable the dashboard widget LinkLens map too"
        note "(ZABBIX_URL と ZABBIX_TOKEN を設定して実行すると、登録と有効化、テンプレートのインポート・更新もします)" \
             "(with ZABBIX_URL and ZABBIX_TOKEN set, this script registers and enables it, and imports or updates the template)"
        return 0
    fi
    command -v python3 >/dev/null 2>&1 || {
        warn "python3 がないため、モジュールの登録とテンプレートのインポートはできません。Zabbixの画面で行ってください" \
             "python3 not found: register the module and import the template in the Zabbix frontend"
        return 0
    }
    template=$HERE/template/linklens_lldp_snmp.yaml
    [ -f "$template" ] || template=''
    info "モジュールの登録とテンプレートの確認をします ($ZABBIX_URL)" "registering the module and checking the template ($ZABBIX_URL)"
    if [ "$DRY" = 1 ]; then
        echo "    + module.get / module.create / module.update: $*"
        [ -z "$template" ] || echo "    + template.get; configuration.import $template (if Zabbix does not have the template, has an older version or lacks items of it)"
        return 0
    fi
    if LL_JA=$JA LL_INSECURE=$INSECURE LL_TEMPLATE=$template python3 -I - "$@" <<'EOF'; then TEMPLATE_DONE=${template:+1}
import json, os, re, ssl, sys, tempfile, time, urllib.error, urllib.request

ja = os.environ.get('LL_JA') == '1'
url = os.environ['ZABBIX_URL'].rstrip('/')
if not url.endswith('api_jsonrpc.php'):
    url += '/api_jsonrpc.php'
ctx = ssl._create_unverified_context() if os.environ.get('LL_INSECURE') == '1' else None


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is refused: it would carry the API token (Authorization) to the address it names."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, 'redirected to %s: give that URL as ZABBIX_URL' % newurl,
                                     headers, fp)


opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=ctx), NoRedirect)
failed = False


def say(text_ja, text_en):
    print('    ' + (text_ja if ja else text_en))


def warn(text_ja, text_en):
    print('WARNING: ' + (text_ja if ja else text_en), file=sys.stderr)


def call(method, params, auth=True, timeout=30):
    body = json.dumps({'jsonrpc': '2.0', 'method': method, 'params': params, 'id': 1}).encode()
    headers = {'Content-Type': 'application/json-rpc'}
    if auth:
        headers['Authorization'] = 'Bearer ' + os.environ['ZABBIX_TOKEN']
    req = urllib.request.Request(url, body, headers)
    with opener.open(req, timeout=timeout) as r:
        res = json.load(r)
    if 'error' in res:
        raise ValueError('%s: %s %s' % (method, res['error'].get('message'), res['error'].get('data')))
    return res['result']


def modules():
    for spec in sys.argv[1:]:
        mid, path = spec.split('=', 1)
        mods = call('module.get', {'output': ['moduleid', 'status', 'relative_path'], 'filter': {'id': mid}})
        if not mods:
            call('module.create', [{'id': mid, 'relative_path': path, 'status': 1}])
            say('%s: 登録して有効にしました' % mid, '%s: registered and enabled' % mid)
        elif mods[0]['relative_path'] != path:
            say('%s: 別の場所で登録済みです(変更しません): %s' % (mid, mods[0]['relative_path']),
                '%s: registered with another path (not changed): %s' % (mid, mods[0]['relative_path']))
        elif str(mods[0]['status']) != '1':
            call('module.update', [{'moduleid': mods[0]['moduleid'], 'status': 1}])
            say('%s: 有効にしました' % mid, '%s: enabled' % mid)
        else:
            say('%s: 登録・有効化済みです' % mid, '%s: already enabled' % mid)


def version_key(v):
    return [int(n) for n in re.findall(r'\d+', v)]


def missing_keys(tid, text):
    """Keys of the items, item prototypes and discovery rules of the template file (text) that the template in Zabbix
    (tid) does not have."""
    keys = {m.strip().strip('\'"') for m in re.findall(r'^ +key: (.+)$', text, re.M)}
    for method in ('item.get', 'itemprototype.get', 'discoveryrule.get'):
        keys -= {i['key_'] for i in call(method, {'output': ['key_'], 'templateids': [tid]})}
    return keys


# The values the template's macros had in the packages before this one. A template that still has one of them was
# never given a value of its own and takes the value of this package; any other value was set by an administrator and
# stays (update_macros()). (A value that changes in tools/build_template.py is added here.)
FORMER_DEFAULTS = {
    '{$LINKLENS.IFNAME.NOT_MATCHES}': (
        '^(Vl|Vlan|vlan|VLAN|Lo|lo|Null|Nu|Po|Port-channel|port-channel|Tunnel|Tu|StackPort|StackSub|CPU|Bluetooth'
        '|bridge|Bridge)',
        '^(Vl|Vlan|vlan|VLAN|Lo|lo|Null|Nu|Po|Port-channel|port-channel|Tunnel|Tu|StackPort|StackSub|CPU|Bluetooth'
        '|bridge|Bridge|cmif[0-9]|enif[0-9]|swif[0-9])',
        '^(Vl|Vlan|vlan|VLAN|Lo|lo|Null|Nu|Po[0-9]|Port-channel|Port-Channel|port-channel|Tunnel|Tu|StackPort|StackSub'
        '|CPU|Bluetooth|bridge|Bridge|BRIDGE|cmif[0-9]|enif[0-9]|swif[0-9])',
    ),
    '{$LINKLENS.LLDPV2.OID}': ('1.3.111.2.802.1.1.13.1',),
}


# The macros of the template in the file of the package (written by tools/build_template.py): one line each for the
# name, the value and the description
MACROS_RE = re.compile(r"^    macros:\n((?:    - macro: .*\n(?:      (?:value|description): .*\n)*)+)(?=    \w+:)", re.M)
IMPORT_KEYS = ('template_groups', 'templates', 'items', 'discoveryRules', 'triggers', 'graphs', 'httptests', 'valueMaps',
               'templateDashboards')


def yaml_scalar(text):
    """A value of the template file on one line: plain, or in single quotes (a quote in it doubled)."""
    text = text.strip()
    if text[:1] == "'" and text[-1:] == "'" and len(text) > 1:
        return text[1:-1].replace("''", "'")
    if text[:1] in ('"', "'", '|', '>', '[', '{', '&', '*', '!'):
        raise ValueError('テンプレートファイルの値が読めません' if ja else 'a value of the template file not read')
    return text


def package_macros(text):
    """The macros of the template file: [{'macro', 'value', 'description'}, ...]."""
    m = MACROS_RE.search(text)
    if not m or len(MACROS_RE.findall(text)) != 1 or text.count('\n    macros:\n') != 1:
        raise ValueError('テンプレートのマクロが読めません' if ja else 'macros of the template file not read')
    macros = []
    for line in m.group(1).splitlines():
        key, value = line[6:].split(': ', 1) if ': ' in line else (line[6:].rstrip(':'), '')
        if line.startswith('    - '):
            macros.append({'macro': '', 'value': '', 'description': ''})
        macros[-1][key] = yaml_scalar(value)
    return macros


def package_template(path):
    """The template file of the package: its text, and what tells which template it is and in which version."""
    with open(path, encoding='utf-8') as f:
        text = f.read()
    # the lines of the template itself, as tools/build_template.py writes them: a description elsewhere in the file
    # (of an item, of a trigger) is not taken for that of the template
    head = re.search(r'^  templates:\n  - uuid: (.+)\n    template: (.+)\n    name: .+\n    description: (.+)\n'
                     r'    vendor:\n      name: (.+)\n      version: (.+)$', text, re.M)
    if not head:
        raise ValueError('%s: %s' % (path, 'テンプレートの名前と版が読めません' if ja else 'template name and version not found'))
    uuid, name, description, vendor, version = (yaml_scalar(value) for value in head.groups())
    return {'text': text, 'uuid': uuid, 'name': name, 'description': description, 'vendor': vendor,
            'version': version}


def update_macros(tid, macros):
    """The macros of the template (tid) for an update: the macros the template does not have yet are added, a macro
    that still has the default of a former package gets the new one, and the descriptions are those of the package.
    Nothing else is touched: not a value an administrator set (of a secret macro, the API does not even tell it),
    not the macros added to the template (the SNMP community, a macro with a context)."""
    have = {m['macro']: m for m in call('usermacro.get', {
        'output': ['hostmacroid', 'macro', 'value', 'type', 'description'], 'hostids': [tid]})}
    for m in macros:
        old = have.get(m['macro'])
        if old is None:
            call('usermacro.create', dict(m, hostid=tid))
            say('マクロ %s を追加しました' % m['macro'], 'macro %s added' % m['macro'])
            continue
        change = {}
        # a secret macro has no value in the answer: never one of these
        if old.get('value') in FORMER_DEFAULTS.get(m['macro'], ()):
            change['value'] = m['value']
        if old.get('description') != m['description']:
            change['description'] = m['description']
        if change:
            call('usermacro.update', dict(change, hostmacroid=old['hostmacroid']))
        if 'value' in change:
            say('マクロ %s は新しい既定値になりました' % m['macro'], 'macro %s has its new default value' % m['macro'])


def update_template(tid, package):
    """Brings the template (tid) to the version of the package. The import updates what the template holds (items,
    rules, triggers, graphs, value maps), not the template itself: of a template it updates, Zabbix replaces the
    macros by those of the file, so that the macros an administrator added are deleted and the values set are
    written over, of secret macros too, which cannot be read to be put back. The macros are brought up to date by
    update_macros(), the description and the version by template.update; the version last, so that the next run
    does all of it again when a call failed."""
    macros = package_macros(package['text'])
    # the template as it is, for going back (Data collection > Templates > Import)
    backup = call('configuration.export', {'options': {'templates': [tid]}, 'format': 'yaml'})
    fd, saved = tempfile.mkstemp(prefix='linklens-template-%s-' % time.strftime('%Y%m%d-%H%M%S'), suffix='.yaml',
                                 dir='/var/tmp' if os.path.isdir('/var/tmp') else None)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(backup)
    say('更新前のテンプレート: %s' % saved, 'the template before the update: %s' % saved)
    update_macros(tid, macros)
    # nothing is deleted: an item a new version no longer has stays, with its history, on the template and the hosts
    rules = {key: {'createMissing': True, 'updateExisting': True} for key in IMPORT_KEYS}
    rules['template_groups'] = rules['templates'] = {'createMissing': True}
    call('configuration.import', {'format': 'yaml', 'source': package['text'], 'rules': rules}, timeout=300)
    call('template.update', {'templateid': tid, 'description': package['description'],
                             'vendor_name': package['vendor'], 'vendor_version': package['version']})


def template(path):
    package = package_template(path)
    name, version = package['name'], package['version']
    output = ['templateid', 'host', 'vendor_version']
    # by name, then by uuid: the import finds a template by its uuid too
    found = call('template.get', {'output': output, 'filter': {'host': name}}) or \
        call('template.get', {'output': output, 'filter': {'uuid': package['uuid']}})
    if not found:
        rules = {key: {'createMissing': True} for key in IMPORT_KEYS}
        call('configuration.import', {'format': 'yaml', 'source': package['text'], 'rules': rules}, timeout=300)
        say('テンプレート %s %s をインポートしました' % (name, version), 'template %s %s imported' % (name, version))
        return
    tid, have = found[0]['templateid'], found[0].get('vendor_version') or ''
    if found[0]['host'] != name:  # not the template as the package names it: left to the administrator
        say('テンプレート %s は名前が変更されているため、更新しません(このパッケージの版: %s)。更新するには、データ収集 > テンプレート の'
            '「インポート」で %s を取り込んでください' % (found[0]['host'], version, path),
            'template %s was renamed: not updated (version of this package: %s); to update it, import %s in Data '
            'collection > Templates > Import' % (found[0]['host'], version, path))
        return
    added = 0
    if have and version_key(have) == version_key(version):
        # the same version without items of this package (the template of another edition of LinkLens): they are added
        added = len(missing_keys(tid, package['text']))
        if not added:
            say('テンプレート %s %s は最新です' % (name, have), 'template %s %s is up to date' % (name, have))
            return
    if have and version_key(have) > version_key(version):
        say('テンプレート %s はこのパッケージ(%s)より新しい版 %s です(変更しません)' % (name, version, have),
            'template %s is %s, newer than that of this package (%s): not changed' % (name, have, version))
        return
    update_template(tid, package)
    if added:
        say('テンプレート %s %s に、このパッケージのアイテム %d 個を追加しました' % (name, version, added),
            'template %s %s: %d items of this package added' % (name, version, added))
    else:
        say('テンプレート %s を %s から %s に更新しました' % (name, have or '(版は不明)', version),
            'template %s updated from %s to %s' % (name, have or '(version unknown)', version))


try:
    for attempt in range(20):  # a recreated web container needs a few seconds
        try:
            call('apiinfo.version', [], auth=False)
            break
        except OSError as e:  # not reachable or 5xx: retried; a wrong URL (404 ...) is not
            if attempt == 19 or (isinstance(e, urllib.error.HTTPError) and e.code < 500):
                raise
            time.sleep(3)
except (OSError, ValueError) as e:
    warn('Zabbix API に接続できません: %s' % e, 'Zabbix API not reachable: %s' % e)
    sys.exit(1)
try:
    modules()
except (OSError, ValueError) as e:
    failed = True
    warn('モジュールを登録できませんでした。管理 > 一般設定 > モジュール で登録してください: %s' % e,
         'the module was not registered, use Administration > General > Modules: %s' % e)
if os.environ.get('LL_TEMPLATE'):
    try:
        template(os.environ['LL_TEMPLATE'])
    except (OSError, ValueError) as e:
        failed = True
        warn('テンプレートをインポート・更新できませんでした。データ収集 > テンプレート の「インポート」で取り込んでください: %s' % e,
             'the template was not imported or updated, use Data collection > Templates > Import: %s' % e)
sys.exit(2 if failed else 0)
EOF
    else
        case $? in
            2) TEMPLATE_DONE=${template:+1} ;;  # each step told what to do
            *) warn "モジュールの登録とテンプレートのインポートは、Zabbixの画面で行ってください" \
                    "register the module and import the template in the Zabbix frontend" ;;
        esac
    fi
}

module_specs() {  # ID=modules/NAME of each module of the package
    for name in $SOURCES; do
        printf '%s=modules/%s ' "$(manifest_value "$HERE/module/$name/manifest.json" id)" "$name"
    done
}

# ---------------------------------------------------------------- Zabbix from packages / source

find_frontends() {
    for dir in /usr/share/zabbix/ui /usr/share/zabbix /var/www/html/zabbix /var/www/zabbix /usr/share/nginx/html/zabbix \
               /srv/www/htdocs/zabbix /var/www/html; do
        # 7.2+ packages: /usr/share/zabbix/ui is the frontend; /usr/share/zabbix keeps small zabbix.php stubs that only
        # show a "moved" notice, without include/
        [ -f "$dir/zabbix.php" ] && [ -f "$dir/include/defines.inc.php" ] && echo "$dir"
    done
    return 0
}

# the user of the PHP that runs the frontend: the Zabbix php-fpm pool of the packages, a running php-fpm / Apache
detect_web_user() {
    for conf in /etc/php-fpm.d/zabbix.conf /etc/php/*/fpm/pool.d/zabbix-php-fpm.conf /etc/php*/php-fpm.d/zabbix.conf; do
        [ -f "$conf" ] || continue
        u=$(sed -n 's/^[[:space:]]*user[[:space:]]*=[[:space:]]*\([^[:space:];]*\).*/\1/p' "$conf" | head -n 1)
        [ -n "$u" ] && { echo "$u"; return 0; }
    done
    for prog in php-fpm httpd apache2; do
        u=$(ps -eo user=,comm= 2>/dev/null | awk -v p="$prog" '$1 != "root" && index($2, p) == 1 { print $1; exit }')
        [ -n "$u" ] && { echo "$u"; return 0; }
    done
    for u in apache www-data wwwrun; do
        id "$u" >/dev/null 2>&1 && { echo "$u"; return 0; }
    done
    return 0
}

install_package() {
    if [ -z "$FRONTEND" ]; then
        found=$(find_frontends)
        [ -n "$found" ] || die "Zabbixのフロントエンドが見つかりません。--frontend で zabbix.php のあるディレクトリを指定してください
    (探す: find / -name zabbix.php -path '*zabbix*' -not -path '/proc/*' 2>/dev/null)" \
            "Zabbix frontend not found: give the directory of zabbix.php with --frontend
    (find / -name zabbix.php -path '*zabbix*' -not -path '/proc/*' 2>/dev/null)"
        [ "$(echo "$found" | wc -l)" -eq 1 ] || die "フロントエンドが複数見つかりました。--frontend で指定してください:
$found" "several frontends found, choose one with --frontend:
$found"
        FRONTEND=$found
    fi
    FRONTEND=${FRONTEND%/}
    [ -f "$FRONTEND/zabbix.php" ] || die "$FRONTEND に zabbix.php がありません" "no zabbix.php in $FRONTEND"
    [ -f "$FRONTEND/include/defines.inc.php" ] || die "$FRONTEND はZabbixのフロントエンドではありません(include/defines.inc.php がありません。7.2 以降のパッケージでは /usr/share/zabbix/ui です)" \
        "$FRONTEND is not a Zabbix frontend (no include/defines.inc.php; with the packages of 7.2 and later it is /usr/share/zabbix/ui)"
    zver=$(sed -n "s/.*define('ZABBIX_VERSION',[[:space:]]*'\([^']*\)').*/\1/p" "$FRONTEND/include/defines.inc.php" 2>/dev/null | head -n 1)
    info "Zabbix ${zver:-?} のフロントエンド: $FRONTEND" "Zabbix ${zver:-?} frontend: $FRONTEND"
    case "$zver" in [1-6].*) die "LinkLens には Zabbix 7.0 以降が必要です" "LinkLens needs Zabbix 7.0 or later" ;; esac

    user=${WEB_USER%%:*}
    [ -n "$user" ] || user=$(detect_web_user)
    [ -n "$user" ] || die "Webサーバーの実行ユーザーがわかりません。--web-user で指定してください" "web server user not found: give it with --web-user"
    id "$user" >/dev/null 2>&1 || die "ユーザー $user がありません" "no user $user"
    group=${WEB_USER#*:}
    [ -n "$WEB_USER" ] && [ "$group" != "$WEB_USER" ] || group=$(id -gn "$user")
    info "Webサーバーの実行ユーザー: $user:$group" "web server user: $user:$group"

    modules=$FRONTEND/modules
    case "$LAYOUT_DIR" in
        "$modules"/*) die "--layout-dir は modules/ の外にしてください(モジュールの更新で消えるため)" "--layout-dir must be outside modules/ (module updates would remove it)" ;;
    esac
    # a layout directory that is not the one in use (--layout-dir, or the default of a new installation)
    current=''
    [ ! -f "$modules/LinkLens/manifest.json" ] || current=$(manifest_value "$modules/LinkLens/manifest.json" layout_dir)
    wanted=$LAYOUT_DIR
    [ -n "$wanted" ] || [ -d "$modules/LinkLens" ] || wanted=$DEFAULT_LAYOUT_DIR
    [ -z "$wanted" ] || [ "$wanted" = "$current" ] || check_new_layout_dir "$wanted"
    for name in $SOURCES; do
        info "$name $VERSION を $modules/$name にインストールします" "installing $name $VERSION into $modules/$name"
        install_module "$name" "$modules/$name" "$LAYOUT_DIR" "$DEFAULT_LAYOUT_DIR"
        [ "$name" = LinkLens ] && layout=$LAYOUT_SETTING
    done
    if [ "$SOURCES" = LinkLens ] && [ -d "$modules/LinkLensMapWidget" ]; then
        warn "Pro版のウィジェット $modules/LinkLensMapWidget が残っています。使わない場合は、モジュールの一覧で無効にしてから削除してください" \
             "the Pro widget $modules/LinkLensMapWidget is still there: disable it in the module list and delete it if it is not used"
    fi

    data=${layout:-$modules/LinkLens/data}
    info "レイアウトの保存先: $data" "layout directory: $data"
    prepare_layout_dir "$data" "$user:$group"
    if selinux_on; then
        info "SELinux: $data に $SELINUX_TYPE を設定します" "SELinux: labelling $data $SELINUX_TYPE"
        selinux_label "$data"
    fi
    # shellcheck disable=SC2046
    setup_zabbix $(module_specs)
}

# ---------------------------------------------------------------- Docker

web_containers() {  # not zabbix-web-service (scheduled reports): it has no frontend
    docker ps --format '{{.Names}} {{.Image}}' 2>/dev/null |
        awk '$2 ~ /zabbix-web-/ && $2 !~ /zabbix-web-service/ { print $1 }'
    return 0
}

label() { v=$(docker inspect -f "{{ index .Config.Labels \"$2\" }}" "$1" 2>/dev/null) || v=''; [ "$v" = '<no value>' ] && v=''; echo "$v"; }

mount_of() {  # CONTAINER DESTINATION -> "TYPE|SOURCE" of the mount there (TYPE: bind / volume)
    docker inspect -f '{{ range .Mounts }}{{ .Destination }}|{{ .Type }}|{{ .Source }}{{ "\n" }}{{ end }}' "$1" |
        awk -F'|' -v d="$2" '$1 == d { print $2 "|" $3; exit }'
}

compose_cmd() {
    if docker compose version >/dev/null 2>&1; then echo 'docker compose'
    elif command -v docker-compose >/dev/null 2>&1; then echo 'docker-compose'
    fi
}

install_docker() {
    command -v docker >/dev/null 2>&1 || die "docker コマンドがありません" "docker not found"
    if [ -z "$CONTAINER" ]; then
        found=$(web_containers)
        [ -n "$found" ] || die "動いているZabbixのWebコンテナ(zabbix/zabbix-web-*)がありません。--container で指定してください" \
                               "no running Zabbix web container (zabbix/zabbix-web-*): give it with --container"
        [ "$(echo "$found" | wc -l)" -eq 1 ] || die "Webコンテナが複数あります。--container で指定してください:
$found" "several web containers, choose one with --container:
$found"
        CONTAINER=$found
    fi
    docker inspect "$CONTAINER" >/dev/null 2>&1 || die "コンテナ $CONTAINER がありません" "no container $CONTAINER"
    root=''
    for dir in /usr/share/zabbix/ui /usr/share/zabbix; do
        docker exec "$CONTAINER" test -f "$dir/zabbix.php" 2>/dev/null && { root=$dir; break; }
    done
    [ -n "$root" ] || die "コンテナ $CONTAINER の中にZabbixのフロントエンドが見つかりません(コンテナが動いているか確認してください)" \
                          "no Zabbix frontend in the container $CONTAINER (is it running?)"
    info "Webコンテナ: $CONTAINER (フロントエンド: $root)" "web container: $CONTAINER (frontend: $root)"

    owner=$WEB_USER
    case "$owner" in  # numeric: a name would be looked up on the host, where it may have another uid
        '') ;;
        *[!0-9:]* | *:*:*) owner=bad ;;
        [0-9]*:[0-9]*) ;;
        *) owner=bad ;;
    esac
    [ "$owner" != bad ] || die "Dockerでは --web-user に数字の uid:gid を指定してください(例: 1997:1995)" \
                               "with Docker, --web-user is a numeric uid:gid (e.g. 1997:1995)"
    if [ -z "$owner" ]; then
        uid=$(docker exec "$CONTAINER" id -u) gid=$(docker exec "$CONTAINER" id -g)
        [ "$uid" != 0 ] || die "コンテナがrootで動いています。--web-user でPHPの実行ユーザーの uid:gid を指定してください" \
                               "the container runs as root: give the uid:gid of the PHP user with --web-user"
        owner=$uid:$gid
    fi
    info "Webサーバーの実行ユーザー(コンテナ内): $owner" "web server user (in the container): $owner"

    z='' zro=':ro'
    if selinux_on; then z=':z' zro=':ro,z'; fi
    missing=''  # mounts to add: "host:container:options" lines
    if [ -z "$HOST_DIR" ]; then  # next to the LinkLens module mounted already (adding the widget of LinkLens Pro)
        mount=$(mount_of "$CONTAINER" "$root/modules/LinkLens")
        case "$mount" in bind\|*) HOST_DIR=$(dirname "${mount#bind|}") ;; *) HOST_DIR=$DEFAULT_HOST_DIR ;; esac
        check_path "$HOST_DIR"  # (of a mount made by hand: it goes into the YAML with the widget)
    fi
    # the layout directory is not mounted yet: the one that will be
    [ -n "$(mount_of "$CONTAINER" "$root/modules/LinkLens/data")" ] || check_new_layout_dir "${LAYOUT_DIR:-$DEFAULT_LAYOUT_DIR}"
    for name in $SOURCES; do
        dest=$root/modules/$name
        mount=$(mount_of "$CONTAINER" "$dest")
        case "$mount" in
            bind\|*) src=${mount#bind|} ;;
            '') src=$HOST_DIR/$name
                missing="$missing$src:$dest$zro
" ;;
            *) die "$dest はボリューム(${mount%%|*})でマウントされています。ホストのディレクトリのマウントに変えてください" \
                   "$dest is mounted as ${mount%%|*}, not a host directory: change it to a bind mount" ;;
        esac
        info "$name $VERSION をホストの $src に置きます" "installing $name $VERSION on the host: $src"
        install_module "$name" "$src" '' '' inplace  # the layouts: a mount on modules/LinkLens/data, not config.layout_dir
    done
    if [ "$SOURCES" = LinkLens ] && [ -n "$(mount_of "$CONTAINER" "$root/modules/LinkLensMapWidget")" ]; then
        warn "Pro版のウィジェットが、Webコンテナにマウントされたままです($root/modules/LinkLensMapWidget)。使わない場合は、モジュールの一覧で無効にしてから、マウントの設定とホストのディレクトリを削除してください" \
             "the Pro widget is still mounted into the web container ($root/modules/LinkLensMapWidget): if it is not used, disable it in the module list, then remove its mount and its directory on the host"
    fi
    data_dest=$root/modules/LinkLens/data
    mount=$(mount_of "$CONTAINER" "$data_dest")
    case "$mount" in
        bind\|*) data=${mount#bind|}
            [ -z "$LAYOUT_DIR" ] || [ "$LAYOUT_DIR" = "$data" ] ||
                warn "レイアウトの保存先はマウント済みの $data のままです(--layout-dir は使いません)" "the layout directory stays $data, mounted already (--layout-dir is not used)"
            info "レイアウトの保存先(ホスト): $data" "layout directory (host): $data"
            prepare_layout_dir "$data" "$owner" ;;
        '') data=${LAYOUT_DIR:-$DEFAULT_LAYOUT_DIR}
            missing="$missing$data:$data_dest$z
"
            info "レイアウトの保存先(ホスト): $data" "layout directory (host): $data"
            prepare_layout_dir "$data" "$owner" ;;
        *) info "レイアウトの保存先: Dockerのボリューム(変更しません)" "layout directory: a Docker volume (not changed)" ;;
    esac

    if [ -z "$missing" ]; then
        info "マウントは設定済みです。Webコンテナを再起動して新しい版を読み込みます" "the mounts are in place: restarting the web container for the new version"
        if confirm "コンテナ $CONTAINER を再起動します。よろしいですか?" "restart the container $CONTAINER?"; then
            run docker restart "$CONTAINER" >/dev/null
        else
            note "あとで再起動してください: docker restart $CONTAINER" "restart it later: docker restart $CONTAINER"
        fi
        # shellcheck disable=SC2046
        setup_zabbix $(module_specs)
        return 0
    fi

    PENDING=1  # every return below leaves the mounts to the user, except the last one
    volumes=$(printf '%s' "$missing" | sed 's/^/      - "/; s/$/"/')
    wd=$(label "$CONTAINER" com.docker.compose.project.working_dir)
    service=$(label "$CONTAINER" com.docker.compose.service)
    project=$(label "$CONTAINER" com.docker.compose.project)
    files=$(label "$CONTAINER" com.docker.compose.project.config_files)
    if [ -z "$wd" ] || [ -z "$service" ]; then
        info "このコンテナはComposeで起動されていません。次の -v を付けてコンテナを作り直してください:" \
             "the container was not started by Compose: recreate it with these options:"
        printf '%s' "$missing" | sed 's/^/    -v /'
        return 0
    fi

    # docker-compose v1 wrote the file names as given: make them absolute
    abs=''
    old_ifs=$IFS IFS=,
    for f in $files; do
        case "$f" in /*) ;; *) f=$wd/$f ;; esac
        abs=${abs:+$abs,}$f
    done
    IFS=$old_ifs
    files=$abs
    # The project reads an override file by itself when it was started without -f: the label then has the compose file,
    # or the compose file and its override file. A file written by this script (MARKER) gets the new mounts appended.
    main=${files%%,*} rest=''
    [ "$main" = "$files" ] || rest=${files#*,}
    override=''
    case "$main" in
        "$wd/compose.yaml") override=compose.override.yaml ;;
        "$wd/compose.yml") override=compose.override.yml ;;
        "$wd/docker-compose.yaml") override=docker-compose.override.yaml ;;
        "$wd/docker-compose.yml") override=docker-compose.override.yml ;;
    esac
    [ -z "$rest" ] || [ "$rest" = "$wd/$override" ] || override=''  # other files given with -f
    if [ -n "$override" ]; then
        out=$wd/$override
        for f in compose.override.yaml compose.override.yml docker-compose.override.yaml docker-compose.override.yml; do
            [ "$f" != "$override" ] && [ -e "$wd/$f" ] && { show_mounts "$wd/$f"; return 0; }
        done
    else
        out=$wd/linklens.compose.yml
    fi
    append=''
    if [ -e "$out" ]; then
        if [ "$(head -n 1 "$out")" = "$MARKER" ] && grep -qx "  $service:" "$out"; then append=1
        else show_mounts "$out"; return 0
        fi
    fi

    if [ -z "$override" ]; then  # started with -f: the file is written, the command is shown
        info "このプロジェクトは -f でファイルを指定して起動されています。マウントを $out に書きます" \
             "the project was started with -f: the mounts are written to $out"
        write_mounts "$out" "$append"
        cmd="docker compose -p $project"
        old_ifs=$IFS IFS=,
        for f in $files; do cmd="$cmd -f $f"; done
        IFS=$old_ifs
        case ",$files," in *",$out,"*) ;; *) cmd="$cmd -f $out" ;; esac
        note "Webコンテナを作り直してください(起動したときと同じ環境変数で):" "recreate the web container (with the environment variables of the start):"
        note "cd $wd && $cmd up -d $service" "cd $wd && $cmd up -d $service"
        return 0
    fi

    # Recreated only if the compose files still give the configuration the container runs with: environment variables
    # of the original start (an image tag such as ${ZBX_VERSION}) are not here under sudo, and the container would come
    # back with another image or settings.
    compose=$(compose_cmd)
    running=$(label "$CONTAINER" com.docker.compose.config-hash)
    now=''
    [ -z "$compose" ] || now=$(cd "$wd" && $compose -p "$project" config --hash "$service" 2>/dev/null | awk '{ print $2 }') || now=''
    if [ -z "$running" ] || [ "$running" != "$now" ]; then
        info "Composeファイルから組み立てた設定が、動いているコンテナと違います(起動時の環境変数や、Composeファイルの変更)。自動では作り直しません" \
             "the compose file gives another configuration than the running container has (environment variables of the start, or a changed file): it is not recreated automatically"
        note "サービス $service の volumes に次を追加し、いつもの方法(同じ環境変数)で作り直してください:" \
             "add these to the volumes of the service $service and recreate it the usual way (with the same environment variables):"
        printf '%s\n' "$volumes"
        return 0
    fi
    confirm "$out にマウントを書き、Webコンテナ $CONTAINER を作り直します。よろしいですか?" "write the mounts into $out and recreate the web container $CONTAINER?" ||
        die "中止しました(モジュールとレイアウトの保存先はホストに用意済みです)" "cancelled (the module and the layout directory are ready on the host)"
    write_mounts "$out" "$append"
    (cd "$wd" && run $compose -p "$project" up -d "$service")
    PENDING=0
    # shellcheck disable=SC2046
    setup_zabbix $(module_specs)
}

show_mounts() {  # FILE: not ours, not changed
    info "$1 は書き換えません。サービス $service の volumes に次を追加し、Webコンテナを作り直してください:" \
         "$1 is not changed: add these to the volumes of the service $service and recreate the web container:"
    printf '%s\n' "$volumes"
}

write_mounts() {  # FILE APPEND: a new file with the service and its volumes, or the volumes appended to ours
    if [ -n "$2" ]; then
        # only those the file does not have yet (a run before this one wrote them, the container is not recreated yet)
        new=$(printf '%s\n' "$volumes" | grep -Fvx -f "$1") || new=''
        if [ -z "$new" ]; then
            info "$1 にはマウントが書かれています" "$1 has the mounts already"
            return 0
        fi
        # A directory of the container the file mounts already, from another directory of the host (that run had
        # another --host-dir / --layout-dir) or with other options: Compose takes no two volumes for one target
        clash=$(printf '%s\n' "$new" | awk -F: '
            { target = $2; sub(/"$/, "", target) }
            NR == FNR { wanted[target] = 1; next }
            target in wanted { sub(/^ *- /, ""); print; exit }' - "$1")
        [ -z "$clash" ] || die "$1 には、コンテナの同じディレクトリへの別のマウントがすでに書かれています: $clash
    それを書いたときと同じ --host-dir / --layout-dir で実行するか、その行を削除してから、もう一度実行してください" \
            "$1 already has another mount for the same directory of the container: $clash
    run again with the --host-dir / --layout-dir of the run that wrote it, or remove that line first"
        info "$1 にマウントを追加します:" "adding the mounts to $1:"
        printf '%s\n' "$new" | sed 's/^/    | /'
        [ "$DRY" = 1 ] || printf '%s\n' "$new" >>"$1"
    else
        info "$1 を作ります:" "writing $1:"
        printf '%s\n%s\n%s\n%s\n%s\n' "$MARKER" 'services:' "  $service:" '    volumes:' "$volumes" | sed 's/^/    | /'
        [ "$DRY" = 1 ] || printf '%s\n%s\n%s\n%s\n%s\n' "$MARKER" 'services:' "  $service:" '    volumes:' "$volumes" >"$1"
    fi
}

# ---------------------------------------------------------------- external check of the template

install_external_scripts() {  # DIR: the ExternalScripts directory of this Zabbix server / proxy
    dir=${1%/}
    check_path "$dir"
    [ -d "$dir" ] || die "$dir がありません。zabbix_server.conf / zabbix_proxy.conf の ExternalScripts のディレクトリを指定してください" \
        "no directory $dir: give the ExternalScripts directory of zabbix_server.conf / zabbix_proxy.conf"
    found=0
    for script in "$HERE"/template/externalscripts/*.sh; do
        [ -f "$script" ] || continue
        found=1
        info "$(basename "$script") を $dir にコピーします" "copying $(basename "$script") to $dir"
        run install -m 755 "$script" "$dir/"
    done
    [ "$found" = 1 ] || die "$HERE/template/externalscripts にスクリプトがありません" "no scripts in $HERE/template/externalscripts"
    command -v snmpbulkwalk >/dev/null 2>&1 || warn "snmpbulkwalk がありません。Net-SNMP のツールをインストールしてください(net-snmp-utils / snmp)" \
        "snmpbulkwalk not found: install the Net-SNMP tools (net-snmp-utils / snmp)"
    info "完了しました。Cisco IOS のホスト(またはテンプレート)でマクロ {\$LINKLENS.CISCO.FDB} を 1 にすると、VLAN別のMACアドレス表を読みます" \
         "done. Set the macro {\$LINKLENS.CISCO.FDB} to 1 on the Cisco IOS hosts (or the template): the MAC address table is read VLAN by VLAN"
    note "プロキシで監視している機器は、そのプロキシでもこのコマンドを実行してください" \
         "for devices monitored by a proxy, run this command on that proxy too"
}

# ---------------------------------------------------------------- main

if [ "$DRY" = 0 ] && [ "$(id -u)" != 0 ]; then
    die "root で実行してください(sudo ./install.sh)。内容の確認だけなら -n" "run as root (sudo ./install.sh); -n only shows what would be done"
fi
if [ -n "$EXT_DIR" ]; then
    [ "$DRY" = 0 ] || info "表示のみ(-n): 何も変更しません" "dry run (-n): nothing is changed"
    install_external_scripts "$EXT_DIR"
    exit 0
fi
if [ "$MODE" = auto ]; then
    have_docker=''
    command -v docker >/dev/null 2>&1 && have_docker=$(web_containers)
    have_package=$(find_frontends)
    if [ -n "$have_docker" ] && [ -n "$have_package" ]; then
        die "Dockerのコンテナ($have_docker)と、パッケージのフロントエンド($have_package)の両方が見つかりました。--docker か --frontend を指定してください" \
            "found a Docker container ($have_docker) and a package frontend ($have_package): choose with --docker or --frontend"
    fi
    if [ -n "$have_docker" ]; then MODE=docker; else MODE=package; fi
fi
[ "$DRY" = 0 ] || info "表示のみ(-n): 何も変更しません" "dry run (-n): nothing is changed"
if [ "$MODE" = docker ]; then install_docker; else install_package; fi
if [ "$PENDING" = 1 ]; then
    info "まだ完了していません。上の表示のとおりに、Webコンテナを作り直してください" \
         "not finished yet: recreate the web container as shown above"
    [ "$DRY" = 1 ] || note "(モジュールとレイアウトの保存先は、ホストに用意済みです)" "(the module and the layout directory are ready on the host)"
    note "そのあと、管理 > 一般設定 > モジュール で「ディレクトリスキャン」を押し、LinkLens を有効にしてください" \
         "then Administration > General > Modules: Scan directory, and enable LinkLens"
    [ "$SOURCES" = LinkLens ] || note "ダッシュボードウィジェット LinkLens map も有効にしてください" "enable the dashboard widget LinkLens map too"
    note "(作り直したあとで、ZABBIX_URL と ZABBIX_TOKEN を設定してこのスクリプトをもう一度実行しても、登録と有効化、テンプレートのインポート・更新ができます)" \
         "(or, after recreating it, run this script again with ZABBIX_URL and ZABBIX_TOKEN set: it registers and enables it, and imports or updates the template)"
    note "テンプレート template/linklens_lldp_snmp.yaml のインポートがまだなら、README の「インストール」を参照してください" \
         "import the template template/linklens_lldp_snmp.yaml if not done yet (README: Installation)"
    exit 0
fi
if [ "$TEMPLATE_DONE" = 1 ]; then
    info "完了しました" "done"
else
    info "完了しました。テンプレート template/linklens_lldp_snmp.yaml のインポートがまだなら、README の「インストール」を参照してください" \
         "done. Import the template template/linklens_lldp_snmp.yaml if not done yet (README: Installation)"
fi
