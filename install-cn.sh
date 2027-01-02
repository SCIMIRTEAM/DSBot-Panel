#!/bin/bash
# DSBot-Panel 中文一键安装脚本
# 通过国内镜像安装 DSBot-Panel 面板、Node.js 24、Napuketto、开源 stub、入站图片补丁和最新 Linux QQ。
# 用法：bash install-cn.sh --help
set -uo pipefail
umask 022

SCRIPT_VERSION="1.0.0"
REPO="SCIMIRTEAM/DSBot-Panel"
APP=/opt/dsbot-panel
DATA=/var/lib/dsbot-panel
NODE_DIR=/opt/node24
export PATH="$NODE_DIR/bin:$PATH"
NAPU=/opt/napuketto
NAPU_DATA=/var/lib/napuketto
SHARED=/var/lib/dsbot-shared
ETC_PANEL=/etc/dsbot-panel
PASSWORD_FILE=/root/dsbot-panel.initial
STATE_DIR=/var/lib/dsbot-panel-installer
LOG_FILE=/var/log/dsbot-panel-install.log
BACKUP_ROOT=/var/backups/dsbot-panel-installer
NPM_REGISTRY_DEFAULT=https://registry.npmmirror.com
NODE_MIRROR=https://npmmirror.com/mirrors/node
PY_STANDALONE_BASE=https://registry.npmmirror.com/-/binary/python-build-standalone
PY_STANDALONE_TAG=20261215
PY_STANDALONE_VER=3.12.16

ASSUME_YES=${DSBOT_YES:-0}
MODE=${DSBOT_MODE:-}
OPT_PORT=${DSBOT_PORT:-}
OPT_BIND=${DSBOT_BIND:-}
OPT_PASSWORD=${DSBOT_ADMIN_PASSWORD:-}
OPT_MIRROR=${DSBOT_APT_MIRROR:-}
OPT_PIP_MIRROR=${DSBOT_PIP_MIRROR:-}
OPT_SOURCE=${DSBOT_SOURCE:-}
OPT_REF=${DSBOT_REF:-main}
OPT_PROXY=${DSBOT_GITHUB_PROXY:-}
OPT_NAPUKETTO=${DSBOT_INSTALL_NAPUKETTO:-}
OPT_FIREWALL=${DSBOT_OPEN_FIREWALL:-}
OPT_PURGE=${DSBOT_PURGE:-0}
OPT_PATCH=${DSBOT_IMAGE_PATCH:-1}
LOCAL_SOURCE=""

usage() {
  cat <<'EOF'
DSBot-Panel 中文一键安装脚本

用法：
  bash install-cn.sh                 交互式安装，逐步引导选择
  bash install-cn.sh -y              非交互安装，全部使用默认值或环境变量
  bash install-cn.sh --upgrade       升级已安装的面板
  bash install-cn.sh --reinstall     重新安装面板程序文件（保留数据和配置）
  bash install-cn.sh --uninstall     卸载（默认保留数据，加 --purge 一并删除数据）

选项：
  -y, --yes                 非交互模式
  --mode <模式>             install / upgrade / reinstall / uninstall
  --port <端口>             面板端口，默认 8080
  --bind <地址>             监听地址，默认 0.0.0.0
  --password-file <文件>    从文件读取管理员密码（默认自动生成）
  --mirror <镜像>           系统软件源：aliyun / tuna / ustc / huawei / keep
  --pip-mirror <镜像>       pip 镜像：tuna / aliyun
  --source <来源>           面板代码来源：auto / local / proxy / github
  --source-dir <目录>       使用本地目录中的面板代码
  --ref <分支或标签>        面板代码版本，默认 main
  --github-proxy <前缀>     指定 GitHub 加速前缀，例如 https://gh-proxy.com/
  --skip-napuketto          不安装 Napuketto 和 Linux QQ（仅限已自行安装的高级用户）
  --no-image-patch          不应用入站图片补丁
  --open-firewall           在防火墙中放行面板端口
  --no-firewall             不修改防火墙
  --purge                   卸载时同时删除面板数据和配置
  -h, --help                显示本帮助

环境变量（与选项作用相同）：
  DSBOT_YES=1  DSBOT_MODE  DSBOT_PORT  DSBOT_BIND  DSBOT_ADMIN_PASSWORD
  DSBOT_APT_MIRROR  DSBOT_PIP_MIRROR  DSBOT_SOURCE  DSBOT_REF  DSBOT_GITHUB_PROXY
  DSBOT_INSTALL_NAPUKETTO=yes|no  DSBOT_OPEN_FIREWALL=yes|no  DSBOT_PURGE=1
EOF
}

while (($#)); do
  case "$1" in
    -y|--yes) ASSUME_YES=1; shift ;;
    --mode) MODE=${2:?缺少模式}; shift 2 ;;
    --upgrade) MODE=upgrade; shift ;;
    --reinstall) MODE=reinstall; shift ;;
    --uninstall) MODE=uninstall; shift ;;
    --port) OPT_PORT=${2:?缺少端口}; shift 2 ;;
    --bind) OPT_BIND=${2:?缺少地址}; shift 2 ;;
    --password-file) OPT_PASSWORD=$(tr -d '\r\n' < "${2:?缺少文件}"); shift 2 ;;
    --mirror) OPT_MIRROR=${2:?缺少镜像}; shift 2 ;;
    --pip-mirror) OPT_PIP_MIRROR=${2:?缺少镜像}; shift 2 ;;
    --source) OPT_SOURCE=${2:?缺少来源}; shift 2 ;;
    --source-dir) LOCAL_SOURCE=${2:?缺少目录}; OPT_SOURCE=local; shift 2 ;;
    --ref) OPT_REF=${2:?缺少版本}; shift 2 ;;
    --github-proxy) OPT_PROXY=${2:?缺少前缀}; shift 2 ;;
    --skip-napuketto) OPT_NAPUKETTO=no; shift ;;
    --no-image-patch) OPT_PATCH=0; shift ;;
    --open-firewall) OPT_FIREWALL=yes; shift ;;
    --no-firewall) OPT_FIREWALL=no; shift ;;
    --purge) OPT_PURGE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$1（使用 --help 查看用法）" >&2; exit 2 ;;
  esac
done

# ---------- 输出与日志 ----------
if [[ -t 1 && -z ${NO_COLOR:-} ]]; then
  C_RED=$'\e[31m'; C_GREEN=$'\e[32m'; C_YELLOW=$'\e[33m'; C_BLUE=$'\e[36m'; C_BOLD=$'\e[1m'; C_OFF=$'\e[0m'
else
  C_RED=""; C_GREEN=""; C_YELLOW=""; C_BLUE=""; C_BOLD=""; C_OFF=""
fi

LOG_READY=0
log() {
  if ((LOG_READY)); then printf '%s %s\n' "$(date '+%F %T')" "$*" >> "$LOG_FILE"; fi
  return 0
}
say()  { printf '%s\n' "$*"; log "$*"; }
info() { printf '%s\n' "  $*"; log "INFO $*"; }
ok()   { printf '%s\n' "  ${C_GREEN}[完成]${C_OFF} $*"; log "OK $*"; }
warn() { printf '%s\n' "  ${C_YELLOW}[注意]${C_OFF} $*"; log "WARN $*"; }
err()  { printf '%s\n' "  ${C_RED}[错误]${C_OFF} $*" >&2; log "ERROR $*"; }
hint() { printf '%s\n' "         $*"; log "HINT $*"; }

INTERACTIVE=0
if [[ $ASSUME_YES != 1 ]] && { : < /dev/tty; } 2>/dev/null; then INTERACTIVE=1; fi

ask() {
  local prompt=$1 default=${2:-} answer=""
  if ((!INTERACTIVE)); then REPLY_VALUE=$default; return 0; fi
  if [[ -n $default ]]; then
    printf '%s' "  $prompt [$default]: " > /dev/tty
  else
    printf '%s' "  $prompt: " > /dev/tty
  fi
  IFS= read -r answer < /dev/tty || answer=""
  [[ -z $answer ]] && answer=$default
  REPLY_VALUE=$answer
  log "ASK $prompt => $answer"
}

ask_secret() {
  local prompt=$1 answer=""
  printf '%s' "  $prompt: " > /dev/tty
  IFS= read -rs answer < /dev/tty || answer=""
  printf '\n' > /dev/tty
  REPLY_VALUE=$answer
}

menu() {
  local title=$1 default=$2; shift 2
  local options=("$@") i
  say ""
  say "  ${C_BOLD}$title${C_OFF}"
  for i in "${!options[@]}"; do
    printf '    %d) %s\n' "$((i + 1))" "${options[$i]}"
  done
  while true; do
    ask "请输入序号" "$default"
    if [[ $REPLY_VALUE =~ ^[0-9]+$ ]] && ((REPLY_VALUE >= 1 && REPLY_VALUE <= ${#options[@]})); then
      MENU_CHOICE=$REPLY_VALUE
      log "MENU $title => ${options[$((MENU_CHOICE - 1))]}"
      return 0
    fi
    if ((!INTERACTIVE)); then MENU_CHOICE=$default; return 0; fi
    warn "请输入 1 到 ${#options[@]} 之间的数字。"
  done
}

confirm() {
  local prompt=$1 default=${2:-y} ans
  while true; do
    if [[ $default == y ]]; then ask "$prompt (Y/n)" "y"; else ask "$prompt (y/N)" "n"; fi
    ans=${REPLY_VALUE,,}
    case "$ans" in
      y|yes) return 0 ;;
      n|no) return 1 ;;
      *) if ((!INTERACTIVE)); then [[ $default == y ]] && return 0 || return 1; fi; warn "请输入 y 或 n。" ;;
    esac
  done
}

STEP_TOTAL=9
step() {
  say ""
  say "${C_BLUE}${C_BOLD}[步骤 $1/$STEP_TOTAL] $2${C_OFF}"
  if [[ -n ${3:-} ]]; then info "$3"; fi
}

die() {
  err "$1"; shift
  local line
  for line in "$@"; do hint "$line"; done
  hint "详细日志：$LOG_FILE"
  exit 1
}

retry_prompt() {
  local what=$1
  if ((!INTERACTIVE)); then return 1; fi
  menu "$what 失败了，接下来怎么做？" 1 "重试一次" "停止安装（已完成的步骤会保留，可重新运行脚本继续）"
  [[ $MENU_CHOICE == 1 ]]
}

run_logged() {
  log "+ $*"
  "$@" >> "$LOG_FILE" 2>&1
}

# ---------- 权限 ----------
if [[ $EUID != 0 ]]; then
  if command -v sudo > /dev/null && [[ ${DSBOT_NO_SUDO:-0} != 1 ]]; then
    echo "需要管理员权限，正在通过 sudo 重新执行……"
    exec sudo -E bash "$0" "$@"
  fi
  echo "请使用 root 用户运行，或先安装 sudo。" >&2
  exit 1
fi

mkdir -p "$(dirname "$LOG_FILE")" "$STATE_DIR"
touch "$LOG_FILE" && chmod 600 "$LOG_FILE"
LOG_READY=1
log "===== install-cn.sh $SCRIPT_VERSION 开始 ====="

WORK_DIR=$(mktemp -d /tmp/dsbot-cn.XXXXXX)
trap 'rm -rf "$WORK_DIR"' EXIT

# ---------- 下载工具 ----------
download() {
  local url=$1 dest=$2 timeout=${3:-600}
  log "DOWNLOAD $url"
  curl -fsSL --connect-timeout 15 --max-time "$timeout" --retry 1 -o "$dest" "$url" >> "$LOG_FILE" 2>&1
}

speed_of() {
  local url=$1 speed
  speed=$(curl -fsSL --connect-timeout 6 --max-time 12 -o /dev/null -w '%{speed_download}' "$url" 2>/dev/null) || speed=0
  printf '%.0f' "${speed:-0}"
}

human_speed() {
  local s=$1
  if ((s <= 0)); then echo "不可用"
  elif ((s >= 1048576)); then awk -v s="$s" 'BEGIN { printf "%.1f MB/s", s / 1048576 }'
  else awk -v s="$s" 'BEGIN { printf "%.0f KB/s", s / 1024 }'
  fi
}

# ---------- 系统检测 ----------
OS_ID="" OS_LIKE="" OS_VERSION="" OS_NAME="" ARCH="" PKG="" INIT="" FAMILY="" SUPPORTED=1 SUPPORT_NOTE=""
detect_system() {
  if [[ -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    OS_ID=${ID:-unknown}; OS_LIKE=${ID_LIKE:-}; OS_VERSION=${VERSION_ID:-}; OS_NAME=${PRETTY_NAME:-$OS_ID}
  fi
  case "$(uname -m)" in
    x86_64|amd64) ARCH=x64 ;;
    aarch64|arm64) ARCH=arm64 ;;
    *) ARCH=$(uname -m); SUPPORTED=0; SUPPORT_NOTE="不支持的 CPU 架构：$(uname -m)，仅支持 x86_64 和 arm64。" ;;
  esac
  if command -v apt-get > /dev/null; then PKG=apt
  elif command -v dnf > /dev/null; then PKG=dnf
  elif command -v yum > /dev/null; then PKG=yum
  fi
  if [[ -d /run/systemd/system ]] && command -v systemctl > /dev/null; then INIT=systemd; else INIT=other; fi
  local major=${OS_VERSION%%.*}
  case "$OS_ID" in
    ubuntu)
      FAMILY=debian
      case "$OS_VERSION" in
        20.04|22.04|24.04|24.10|25.04|25.10|26.04) ;;
        *) SUPPORTED=0; SUPPORT_NOTE="Ubuntu $OS_VERSION 未经过测试，建议使用 Ubuntu 20.04 至 24.04。" ;;
      esac ;;
    debian)
      FAMILY=debian
      case "$major" in
        11|12|13) ;;
        *) SUPPORTED=0; SUPPORT_NOTE="Debian $OS_VERSION 未经过测试，建议使用 Debian 11 或 12。" ;;
      esac ;;
    rocky|almalinux|rhel|centos|ol)
      FAMILY=rhel
      if [[ $major != 9 && $major != 10 ]]; then SUPPORTED=0; SUPPORT_NOTE="$OS_NAME 未经过测试，建议使用 9 系列版本。"; fi ;;
    openEuler|openeuler|alinux|anolis)
      FAMILY=rhel ;;
    *)
      if [[ " $OS_LIKE " == *" rhel "* || " $OS_LIKE " == *" fedora "* ]]; then FAMILY=rhel
      elif [[ " $OS_LIKE " == *" debian "* ]]; then FAMILY=debian
      fi
      SUPPORTED=0; SUPPORT_NOTE="未识别或不支持的系统：$OS_NAME。" ;;
  esac
  if [[ -z $FAMILY ]]; then SUPPORTED=0; SUPPORT_NOTE="无法判断系统类型：$OS_NAME。"; fi
  if [[ $INIT != systemd ]]; then SUPPORTED=0; SUPPORT_NOTE="$SUPPORT_NOTE 系统没有使用 systemd，面板依赖 systemd 管理服务。"; fi
}

DISK_FREE_MB=0 MEM_MB=0
check_resources() {
  DISK_FREE_MB=$(df -Pm /opt 2>/dev/null | awk 'NR == 2 { print $4 }')
  if [[ -z $DISK_FREE_MB ]]; then DISK_FREE_MB=$(df -Pm / | awk 'NR == 2 { print $4 }'); fi
  MEM_MB=$(awk '/MemTotal/ { printf "%d", $2 / 1024 }' /proc/meminfo)
}

port_in_use() {
  local port=$1
  if command -v ss > /dev/null; then
    ss -ltnH 2>/dev/null | awk '{ print $4 }' | grep -Eq "[:.]$port\$"
  elif command -v netstat > /dev/null; then
    netstat -ltn 2>/dev/null | awk '{ print $4 }' | grep -Eq "[:.]$port\$"
  else
    return 1
  fi
}

panel_installed() { [[ -f $APP/server/index.js && -f /etc/systemd/system/dsbot-panel.service ]]; }
napuketto_installed() {
  [[ -s $NAPU/node_modules/@napuketto/cli/dist/index.mjs && -s $NAPU/stub/libnapuketto_stub.so && -s /etc/napuketto/qq.env ]]
}

# ---------- 软件源镜像 ----------
MIRROR_KEYS=(aliyun tuna ustc huawei)
mirror_name() {
  case "$1" in
    aliyun) echo "阿里云" ;;
    tuna) echo "清华大学 TUNA" ;;
    ustc) echo "中国科学技术大学 USTC" ;;
    huawei) echo "华为云" ;;
    keep) echo "保持现有软件源" ;;
    *) echo "$1" ;;
  esac
}
mirror_host() {
  case "$1" in
    aliyun) echo "mirrors.aliyun.com" ;;
    tuna) echo "mirrors.tuna.tsinghua.edu.cn" ;;
    ustc) echo "mirrors.ustc.edu.cn" ;;
    huawei) echo "repo.huaweicloud.com" ;;
  esac
}
distro_path() {
  case "$OS_ID" in
    ubuntu) if [[ $ARCH == arm64 ]]; then echo ubuntu-ports; else echo ubuntu; fi ;;
    debian) echo debian ;;
    rocky) echo rocky ;;
    almalinux) echo almalinux ;;
    centos) echo centos-stream ;;
    openEuler|openeuler) echo openeuler ;;
    alinux) echo alinux ;;
    anolis) echo anolis ;;
    *) if [[ $FAMILY == debian ]]; then echo debian; else echo rocky; fi ;;
  esac
}
mirror_test_url() {
  echo "https://$(mirror_host "$1")/$(distro_path)/"
}

APT_MIRROR=keep
choose_apt_mirror() {
  local keys=("${MIRROR_KEYS[@]}") speeds=() best="" best_speed=0 i k s names=() default=1
  info "正在测试各软件源镜像的速度，请稍候……"
  for i in "${!keys[@]}"; do
    k=${keys[$i]}
    s=$(speed_of "$(mirror_test_url "$k")")
    speeds[i]=$s
    printf '    %-28s %s\n' "$(mirror_name "$k")" "$(human_speed "$s")"
    if ((s > best_speed)); then best_speed=$s; best=$k; fi
  done
  [[ -z $best ]] && best=aliyun
  for i in "${!keys[@]}"; do
    names+=("$(mirror_name "${keys[$i]}")（$(human_speed "${speeds[$i]}")）")
  done
  names+=("保持现有软件源，不做修改")
  for i in "${!keys[@]}"; do [[ ${keys[$i]} == "$best" ]] && default=$((i + 1)); done
  if [[ -n $OPT_MIRROR ]]; then
    APT_MIRROR=$OPT_MIRROR
  elif ((INTERACTIVE)); then
    menu "选择系统软件源镜像（推荐速度最快的：$(mirror_name "$best")）" "$default" "${names[@]}"
    if ((MENU_CHOICE == 5)); then APT_MIRROR=keep; else APT_MIRROR=${keys[$((MENU_CHOICE - 1))]}; fi
  else
    APT_MIRROR=$best
  fi
  case "$APT_MIRROR" in
    aliyun|tuna|ustc|huawei|keep) ;;
    *) die "未知的软件源镜像：$APT_MIRROR" "可选：aliyun、tuna、ustc、huawei、keep" ;;
  esac
  info "系统软件源：$(mirror_name "$APT_MIRROR")"
}

backup_sources() {
  local dir
  dir="$BACKUP_ROOT/sources-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$dir"
  if [[ $FAMILY == debian ]]; then
    cp -a /etc/apt/sources.list "$dir/" 2>/dev/null || true
    cp -a /etc/apt/sources.list.d "$dir/" 2>/dev/null || true
  else
    cp -a /etc/yum.repos.d "$dir/" 2>/dev/null || true
  fi
  echo "$dir" > "$STATE_DIR/sources-backup"
  ok "原软件源已备份到 $dir"
}

apply_apt_mirror() {
  if [[ $APT_MIRROR == keep ]]; then info "保持现有软件源。"; return 0; fi
  local host path url sec codename f
  host=$(mirror_host "$APT_MIRROR"); path=$(distro_path)
  url="https://$host/$path"
  backup_sources
  if [[ $FAMILY == debian ]]; then
    codename=$( (. /etc/os-release; echo "${VERSION_CODENAME:-}") )
    if [[ -z $codename ]]; then warn "无法识别系统代号，保持现有软件源。"; return 0; fi
    if [[ $OS_ID == debian ]]; then sec="$url-security"; else sec="$url"; fi
    mkdir -p /etc/apt/sources.list.d
    if [[ -f /etc/apt/sources.list ]]; then cp /dev/null /etc/apt/sources.list; fi
    for f in /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
      [[ -e $f ]] || continue
      [[ $f == /etc/apt/sources.list.d/dsbot-mirror.sources ]] && continue
      mv "$f" "$f.dsbot-disabled"
    done
    if [[ $OS_ID == ubuntu ]]; then
      cat > /etc/apt/sources.list.d/dsbot-mirror.sources <<EOF
Types: deb
URIs: $url
Suites: $codename $codename-updates $codename-backports
Components: main restricted universe multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg

Types: deb
URIs: $sec
Suites: $codename-security
Components: main restricted universe multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
EOF
      if [[ ! -f /usr/share/keyrings/ubuntu-archive-keyring.gpg ]]; then sed -i '/Signed-By/d' /etc/apt/sources.list.d/dsbot-mirror.sources; fi
    else
      cat > /etc/apt/sources.list.d/dsbot-mirror.sources <<EOF
Types: deb
URIs: $url
Suites: $codename $codename-updates
Components: main contrib non-free non-free-firmware
Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg

Types: deb
URIs: $sec
Suites: $codename-security
Components: main contrib non-free non-free-firmware
Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg
EOF
      if [[ ! -f /usr/share/keyrings/debian-archive-keyring.gpg ]]; then sed -i '/Signed-By/d' /etc/apt/sources.list.d/dsbot-mirror.sources; fi
      # Debian 11 没有 non-free-firmware 组件
      if [[ ${OS_VERSION%%.*} == 11 ]]; then sed -i 's/ non-free-firmware//' /etc/apt/sources.list.d/dsbot-mirror.sources; fi
      # Debian 11 的安全更新已移到 debian-archive，原来的 debian-security 目录里的软件包会返回 404。
      if [[ $codename == bullseye ]]; then
        local archived=""
        for archived in "https://$host/debian-archive/debian-security" "https://mirrors.aliyun.com/debian-archive/debian-security" "https://repo.huaweicloud.com/debian-archive/debian-security"; do
          if curl -fsI --max-time 15 "$archived/dists/bullseye-security/Release" > /dev/null 2>&1; then break; fi
          archived=""
        done
        if [[ -n $archived ]]; then
          sed -i "s|^URIs: $sec$|URIs: $archived|" /etc/apt/sources.list.d/dsbot-mirror.sources
          info "Debian 11 的安全更新改用归档镜像：$archived"
        fi
      fi
    fi
  else
    for f in /etc/yum.repos.d/*.repo; do
      [[ -e $f ]] || continue
      sed -i -E \
        -e 's|^([[:space:]]*)metalink=|\1#dsbot#metalink=|I' \
        -e 's|^([[:space:]]*)mirrorlist=|\1#dsbot#mirrorlist=|I' \
        -e "s|^([[:space:]]*baseurl=)https?://[^/]+/|\1https://$host/|I" \
        "$f"
    done
    rhel_fill_baseurl "$host"
  fi
  ok "软件源已切换为 $(mirror_name "$APT_MIRROR")"
}

rhel_fill_baseurl() {
  local host=$1 f base
  case "$OS_ID" in
    rocky) base="https://$host/rocky/\$releasever/" ;;
    almalinux) base="https://$host/almalinux/\$releasever/" ;;
    *) return 0 ;;
  esac
  for f in /etc/yum.repos.d/*.repo; do
    [[ -e $f ]] || continue
    grep -q '^#dsbot#' "$f" || continue
    grep -q '^[[:space:]]*baseurl=' "$f" && continue
    awk -v base="$base" '
      /^\[/ { section=$0; print; next }
      /^#dsbot#/ && section != "" && !done[section] {
        print
        name=section; gsub(/[\[\]]/, "", name)
        lname=tolower(name)
        if (lname ~ /baseos/) print "baseurl=" base "BaseOS/$basearch/os/"
        else if (lname ~ /appstream/) print "baseurl=" base "AppStream/$basearch/os/"
        else if (lname ~ /extras/) print "baseurl=" base "extras/$basearch/os/"
        done[section]=1
        next
      }
      { print }
    ' "$f" > "$f.dsbot-tmp" && mv "$f.dsbot-tmp" "$f"
  done
}

pkg_update() {
  if [[ $FAMILY == debian ]]; then
    run_logged env DEBIAN_FRONTEND=noninteractive apt-get update -q
  else
    run_logged "$PKG" -q makecache
  fi
}

pkg_install() {
  if [[ $FAMILY == debian ]]; then
    run_logged env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends "$@"
  else
    run_logged "$PKG" install -y -q "$@"
  fi
}

pkg_install_any() {
  local p
  for p in "$@"; do
    if pkg_install "$p"; then return 0; fi
  done
  return 1
}

PIP_INDEX=https://pypi.tuna.tsinghua.edu.cn/simple
choose_pip_mirror() {
  local t a default=1
  t=$(speed_of https://pypi.tuna.tsinghua.edu.cn/simple/pip/)
  a=$(speed_of https://mirrors.aliyun.com/pypi/simple/pip/)
  if [[ -n $OPT_PIP_MIRROR ]]; then
    if [[ $OPT_PIP_MIRROR == aliyun ]]; then PIP_INDEX=https://mirrors.aliyun.com/pypi/simple/; fi
  elif ((INTERACTIVE)); then
    ((a > t)) && default=2
    menu "选择 pip 镜像（用于以后安装 Python 插件依赖）" "$default" \
      "清华大学 TUNA（$(human_speed "$t")）" "阿里云（$(human_speed "$a")）"
    if ((MENU_CHOICE == 2)); then PIP_INDEX=https://mirrors.aliyun.com/pypi/simple/; fi
  elif ((a > t)); then
    PIP_INDEX=https://mirrors.aliyun.com/pypi/simple/
  fi
  if [[ ! -f /etc/pip.conf ]] || grep -q 'dsbot-panel-installer' /etc/pip.conf 2>/dev/null; then
    printf '# dsbot-panel-installer\n[global]\nindex-url = %s\n' "$PIP_INDEX" > /etc/pip.conf
  fi
  info "pip 镜像：$PIP_INDEX"
}

# ---------- 步骤 1：环境检查 ----------
step_check() {
  step 1 "检查系统环境" "查看操作系统、CPU 架构、systemd、磁盘、内存和权限，确认能否安装。"
  detect_system
  check_resources
  info "操作系统：$OS_NAME"
  info "CPU 架构：$ARCH"
  info "包管理器：${PKG:-未找到}"
  if [[ $INIT == systemd ]]; then info "启动系统：systemd"; else info "启动系统：不是 systemd"; fi
  info "可用磁盘：${DISK_FREE_MB} MB    内存：${MEM_MB} MB"
  if [[ -z $PKG ]]; then die "没有找到 apt 或 dnf/yum，无法自动安装依赖。" "请使用 Ubuntu、Debian 或 Rocky Linux 等系统。"; fi
  if ((SUPPORTED == 0)); then
    warn "$SUPPORT_NOTE"
    warn "可以继续尝试安装，但可能遇到问题。"
    confirm "是否仍要继续？" n || die "已取消安装。"
  else
    ok "系统在支持范围内。"
  fi
  local need=2048
  if [[ $OPT_NAPUKETTO == no ]]; then need=800; fi
  if ((DISK_FREE_MB < need)); then
    warn "可用磁盘不足 ${need} MB，安装可能失败。请清理磁盘后重试。"
    confirm "是否仍要继续？" n || die "已取消安装。" "可以先清理软件缓存，并删除不需要的大文件。"
  fi
  if ((MEM_MB < 900)); then
    warn "内存少于 1 GB，运行 QQ 可能不稳定。建议至少 1 GB 内存。"
  fi
  if panel_installed; then info "检测到已安装的 DSBot-Panel。"; fi
}

# ---------- 步骤 2：软件源 ----------
step_sources() {
  step 2 "选择软件源镜像" "把系统软件源换成国内镜像，加快下载。修改前会自动备份原文件。"
  if ! command -v curl > /dev/null; then
    info "正在安装 curl，用于测试镜像速度……"
    pkg_install ca-certificates curl || warn "curl 安装失败，将跳过速度测试。"
  fi
  choose_apt_mirror
  local tries=0
  while true; do
    apply_apt_mirror
    info "正在更新软件源缓存……"
    if pkg_update; then ok "软件源可用。"; break; fi
    tries=$((tries + 1))
    err "更新软件源失败。"
    hint "可能是网络问题或镜像暂时不可用。"
    if ((INTERACTIVE)); then
      menu "请选择" 1 "换一个镜像重试" "保持现有软件源继续" "停止安装"
      case $MENU_CHOICE in
        1) OPT_MIRROR=""; choose_apt_mirror ;;
        2) APT_MIRROR=keep ;;
        *) die "已停止安装。" ;;
      esac
    elif ((tries < 3)); then
      warn "自动改用现有软件源重试。"
      APT_MIRROR=keep
    else
      die "软件源不可用。" "请检查服务器网络和 DNS，然后重新运行脚本。"
    fi
  done
  choose_pip_mirror
}

# ---------- 步骤 3：系统依赖 ----------
PYTHON_BIN=/usr/bin/python3
py_version_ok() {
  "$1" -c 'import sys, tomllib; sys.exit(0 if sys.version_info >= (3, 11) else 1)' > /dev/null 2>&1
}

ensure_python() {
  if [[ -x /usr/bin/python3 ]] && py_version_ok /usr/bin/python3; then
    PYTHON_BIN=/usr/bin/python3
    ok "Python：$(/usr/bin/python3 --version 2>&1)"
    return 0
  fi
  if [[ -x /opt/dsbot-python/bin/python3 ]] && py_version_ok /opt/dsbot-python/bin/python3; then
    PYTHON_BIN=/opt/dsbot-python/bin/python3
    ok "Python：$(/opt/dsbot-python/bin/python3 --version 2>&1)（/opt/dsbot-python）"
    return 0
  fi
  warn "系统 Python 版本低于 3.11，面板辅助程序需要 Python 3.11 以上。"
  info "将从 npmmirror 下载独立的 Python $PY_STANDALONE_VER，安装到 /opt/dsbot-python，不改动系统 Python。"
  local arch_tag=x86_64 name
  if [[ $ARCH == arm64 ]]; then arch_tag=aarch64; fi
  name="cpython-${PY_STANDALONE_VER}+${PY_STANDALONE_TAG}-${arch_tag}-unknown-linux-gnu-install_only.tar.gz"
  while true; do
    if download "$PY_STANDALONE_BASE/$PY_STANDALONE_TAG/$name" "$WORK_DIR/python.tar.gz" 600; then
      rm -rf /opt/dsbot-python "$WORK_DIR/pyextract"
      mkdir -p "$WORK_DIR/pyextract"
      if tar -xzf "$WORK_DIR/python.tar.gz" -C "$WORK_DIR/pyextract" && mv "$WORK_DIR/pyextract/python" /opt/dsbot-python; then
        chown -R root:root /opt/dsbot-python
        chmod -R go-w /opt/dsbot-python
        if py_version_ok /opt/dsbot-python/bin/python3; then
          PYTHON_BIN=/opt/dsbot-python/bin/python3
          ok "已安装 $($PYTHON_BIN --version 2>&1) 到 /opt/dsbot-python"
          warn "Python 插件仍使用系统自带的 python3，旧系统上部分插件可能需要更新的 Python。"
          return 0
        fi
      fi
    fi
    err "下载或安装 Python 失败。"
    retry_prompt "安装 Python" && continue
    die "无法安装 Python 3.11 以上版本。" "请检查网络后重新运行脚本。"
  done
}

INSTALL_NAPUKETTO=yes
step_deps() {
  step 3 "安装系统依赖和运行库" "安装 curl、sudo、编译工具，以及 Linux QQ 需要的图形和系统库。"
  local tries=0 base_ok
  while true; do
    info "正在安装基础工具……"
    base_ok=1
    if [[ $FAMILY == debian ]]; then
      pkg_install ca-certificates curl tar xz-utils sudo binutils gcc make patch python3 python3-pip openssl util-linux libc6-dev || base_ok=0
    else
      rhel_base=(ca-certificates tar xz sudo binutils gcc make patch python3 python3-pip openssl util-linux which glibc-devel)
      command -v curl > /dev/null || rhel_base+=(curl)
      pkg_install "${rhel_base[@]}" || base_ok=0
    fi
    if ((base_ok)); then ok "基础工具已就绪。"; break; fi
    tries=$((tries + 1))
    err "安装基础工具失败。"
    if retry_prompt "安装基础工具"; then continue; fi
    if ((INTERACTIVE)); then die "已停止安装。"; fi
    if ((tries >= 3)); then die "安装基础工具失败。" "请查看日志，确认软件源可用。"; fi
  done
  if [[ $INSTALL_NAPUKETTO == yes ]]; then
    info "正在安装 Linux QQ 需要的运行库……"
    if [[ $FAMILY == debian ]]; then
      pkg_install_any libgtk-3-0t64 libgtk-3-0 || warn "libgtk-3 安装失败，QQ 可能无法启动。"
      pkg_install_any libnotify4t64 libnotify4 || true
      pkg_install libnss3 || warn "libnss3 安装失败。"
      pkg_install libxss1 || true
      pkg_install_any libxtst6t64 libxtst6 || true
      pkg_install_any libatspi2.0-0t64 libatspi2.0-0 || true
      pkg_install libuuid1 || true
      pkg_install libsecret-1-0 || true
      pkg_install_any libasound2t64 libasound2 || true
      pkg_install libgbm1 || true
      pkg_install libdrm2 || true
      pkg_install libxkbcommon0 || true
      pkg_install libxcomposite1 || true
      pkg_install libxdamage1 || true
      pkg_install libxrandr2 || true
      pkg_install libxshmfence1 || true
      pkg_install_any libcups2t64 libcups2 || true
      pkg_install_any libglib2.0-0t64 libglib2.0-0 || true
      pkg_install_any libgnutls30t64 libgnutls30 || warn "libgnutls 安装失败，QQ 可能无法启动。"
      pkg_install libx11-xcb1 || true
      pkg_install xdg-utils || true
    else
      pkg_install gtk3 libnotify nss libXScrnSaver libXtst at-spi2-core libuuid libsecret alsa-lib mesa-libgbm libdrm libxkbcommon libXcomposite libXdamage libXrandr libxshmfence cups-libs glib2 gnutls libX11-xcb xdg-utils || warn "部分运行库安装失败，QQ 可能无法启动。"
    fi
    ok "运行库处理完成。"
  fi
  ensure_python
}

# ---------- 步骤 4：Node.js ----------
node_latest_v24() {
  download "$NODE_MIRROR/index.json" "$WORK_DIR/node-index.json" 60 || return 1
  python3 - "$WORK_DIR/node-index.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
best = None
for item in data:
    v = item["version"]
    if not v.startswith("v24."):
        continue
    parts = tuple(int(x) for x in v[1:].split("."))
    if parts < (24, 11, 0):
        continue
    if best is None or parts > best[0]:
        best = (parts, v)
if best:
    print(best[1])
PY
}

setup_npm_registry() {
  mkdir -p "$NODE_DIR/etc"
  printf 'registry=%s\n' "$NPM_REGISTRY_DEFAULT" > "$NODE_DIR/etc/npmrc"
  ok "npm 源已设为 npmmirror。"
}

step_node() {
  step 4 "安装 Node.js 24" "从 npmmirror 下载 Node.js 24 二进制包，安装到 /opt/node24，并把 npm 源设为 npmmirror。"
  if [[ -x $NODE_DIR/bin/node ]]; then
    local cur
    cur=$($NODE_DIR/bin/node --version 2>/dev/null || echo none)
    if [[ $cur =~ ^v24\.([0-9]+)\. ]] && ((BASH_REMATCH[1] >= 11)); then
      ok "已安装 Node.js $cur，跳过下载。"
      setup_npm_registry
      return 0
    fi
    info "当前 $NODE_DIR 中的 Node.js 版本为 $cur，将安装 Node.js 24。"
  fi
  local ver file expect actual
  while true; do
    ver=$(node_latest_v24) || ver=""
    [[ -z $ver ]] && ver=v24.24.0
    file="node-$ver-linux-$ARCH.tar.xz"
    info "正在下载 Node.js $ver（$file）……"
    if download "$NODE_MIRROR/$ver/$file" "$WORK_DIR/$file" 900 &&
       download "$NODE_MIRROR/$ver/SHASUMS256.txt" "$WORK_DIR/SHASUMS256.txt" 60; then
      expect=$(awk -v f="$file" '$2 == f { print $1 }' "$WORK_DIR/SHASUMS256.txt")
      actual=$(sha256sum "$WORK_DIR/$file" | awk '{ print $1 }')
      if [[ -n $expect && $expect == "$actual" ]]; then
        rm -rf "$WORK_DIR/node" && mkdir -p "$WORK_DIR/node"
        if tar -xJf "$WORK_DIR/$file" -C "$WORK_DIR/node" --strip-components=1; then
          rm -rf "$NODE_DIR.new" "$NODE_DIR.old"
          mv "$WORK_DIR/node" "$NODE_DIR.new"
          if [[ -d $NODE_DIR ]]; then mv "$NODE_DIR" "$NODE_DIR.old"; fi
          mv "$NODE_DIR.new" "$NODE_DIR"
          rm -rf "$NODE_DIR.old"
          chown -R root:root "$NODE_DIR"
          chmod -R go-w "$NODE_DIR"
          ok "Node.js $($NODE_DIR/bin/node --version) 已安装到 $NODE_DIR"
          setup_npm_registry
          return 0
        fi
      else
        err "Node.js 安装包校验失败，文件可能下载不完整。"
      fi
    else
      err "下载 Node.js 失败。"
    fi
    hint "请检查能否访问 $NODE_MIRROR 。"
    retry_prompt "安装 Node.js" && continue
    die "Node.js 安装失败。" "检查网络后重新运行脚本即可继续。"
  done
}

# ---------- 步骤 5：面板代码 ----------
PROXY_PREFIXES=("https://gh-proxy.com/" "https://ghproxy.net/")
SOURCE_DIR=""
SOURCE_CHOICE=auto

script_dir() {
  local src=${BASH_SOURCE[0]:-}
  [[ -n $src && -f $src ]] || return 1
  (cd "$(dirname "$src")" && pwd)
}

is_panel_source() {
  [[ -f $1/install.sh && -f $1/server/index.js && -f $1/helper/dsbot-panel-helper ]]
}

archive_urls() {
  local path="https://github.com/$REPO/archive/refs/heads/$OPT_REF.tar.gz" p
  if [[ $OPT_REF =~ ^v[0-9] ]]; then path="https://github.com/$REPO/archive/refs/tags/$OPT_REF.tar.gz"; fi
  if [[ -n $OPT_PROXY ]]; then echo "${OPT_PROXY%/}/$path"; fi
  if [[ $SOURCE_CHOICE != github ]]; then
    for p in "${PROXY_PREFIXES[@]}"; do echo "$p$path"; done
  fi
  echo "$path"
  echo "https://codeload.github.com/$REPO/tar.gz/refs/heads/$OPT_REF"
}

fetch_source() {
  local url dest="$WORK_DIR/panel.tar.gz"
  while IFS= read -r url; do
    info "尝试下载：$url"
    if download "$url" "$dest" 300 && tar -tzf "$dest" > /dev/null 2>&1; then
      rm -rf "$WORK_DIR/src" && mkdir -p "$WORK_DIR/src"
      tar -xzf "$dest" -C "$WORK_DIR/src" --strip-components=1 || continue
      if is_panel_source "$WORK_DIR/src"; then
        SOURCE_DIR="$WORK_DIR/src"
        ok "面板代码下载完成。"
        return 0
      fi
    fi
    warn "这个地址下载失败，换下一个地址。"
  done < <(archive_urls)
  return 1
}

step_source() {
  step 5 "获取面板代码" "从 GitHub 下载 DSBot-Panel 源码。国内访问 GitHub 可能较慢，默认优先使用加速镜像，失败会自动切换。"
  local here=""
  here=$(script_dir || true)
  if [[ -n $LOCAL_SOURCE ]]; then
    is_panel_source "$LOCAL_SOURCE" || die "目录 $LOCAL_SOURCE 中没有找到面板代码。"
    SOURCE_DIR=$(cd "$LOCAL_SOURCE" && pwd)
  elif [[ -n $here ]] && is_panel_source "$here"; then
    SOURCE_CHOICE=local
  fi
  if [[ -z $SOURCE_DIR ]]; then
    if [[ -n $OPT_SOURCE && $OPT_SOURCE != local ]]; then
      SOURCE_CHOICE=$OPT_SOURCE
    elif [[ $OPT_SOURCE == local ]]; then
      SOURCE_CHOICE=local
    elif ((INTERACTIVE)); then
      local opts=("自动选择：先试加速镜像，失败再试 GitHub 直连（推荐）" "只使用 GitHub 加速镜像" "GitHub 直连")
      if [[ $SOURCE_CHOICE == local ]]; then opts+=("使用脚本所在目录的本地代码：$here"); fi
      menu "选择面板代码的下载方式" 1 "${opts[@]}"
      case $MENU_CHOICE in
        1) SOURCE_CHOICE=auto ;;
        2) SOURCE_CHOICE=proxy ;;
        3) SOURCE_CHOICE=github ;;
        4) SOURCE_CHOICE=local; SOURCE_DIR=$here ;;
      esac
    elif [[ $SOURCE_CHOICE == local ]]; then
      SOURCE_DIR=$here
    fi
  fi
  if [[ -z $SOURCE_DIR && $SOURCE_CHOICE == local ]]; then
    if [[ -n $here ]] && is_panel_source "$here"; then SOURCE_DIR=$here; fi
    if [[ -z $SOURCE_DIR ]]; then die "没有找到本地代码。" "请在 DSBot-Panel 源码目录中运行脚本，或使用 --source-dir 指定目录。"; fi
  fi
  if [[ -n $SOURCE_DIR && $SOURCE_CHOICE == local && $MODE_EFFECTIVE == upgrade ]] && ((INTERACTIVE)); then
    if ! confirm "升级时是否改用网上的最新代码，而不是本地目录？" n; then :; else SOURCE_DIR=""; SOURCE_CHOICE=auto; fi
  fi
  while [[ -z $SOURCE_DIR ]]; do
    if fetch_source; then break; fi
    err "无法下载面板代码。"
    hint "可以稍后重试，或先手动下载源码压缩包，解压后在目录中运行：sudo bash install-cn.sh --source local"
    if ((INTERACTIVE)); then
      menu "请选择" 1 "重试（加速镜像优先）" "改用 GitHub 直连" "停止安装"
      case $MENU_CHOICE in
        1) SOURCE_CHOICE=auto ;;
        2) SOURCE_CHOICE=github ;;
        *) die "已停止安装。" ;;
      esac
    else
      die "无法下载面板代码。" "请检查网络，或手动下载源码后使用 --source local。"
    fi
  done
  ok "使用面板代码：$SOURCE_DIR"
}

# ---------- 步骤 6：Napuketto 与 Linux QQ ----------
choose_napuketto() {
  if [[ -n $OPT_NAPUKETTO ]]; then
    if [[ $OPT_NAPUKETTO == no ]]; then INSTALL_NAPUKETTO=no; else INSTALL_NAPUKETTO=yes; fi
    return
  fi
  if ((INTERACTIVE)); then
    menu "Napuketto 和 Linux QQ（面板通过它们连接 QQ，默认安装）" 1 \
      "安装最新的 Napuketto、开源 stub、图片补丁和最新 Linux QQ（推荐）" \
      "跳过，我已经自行安装好了（高级选项）"
    if ((MENU_CHOICE == 2)); then INSTALL_NAPUKETTO=no; fi
  fi
}

NAPU_STAGE=""
npm_install_napuketto() {
  local stage="$NAPU/.install-stage" registry
  rm -rf "$stage" && mkdir -p "$stage"
  printf '{"name":"napuketto-runtime","private":true}\n' > "$stage/package.json"
  local registries=("$NPM_REGISTRY_DEFAULT" "https://mirrors.cloud.tencent.com/npm" "https://repo.huaweicloud.com/repository/npm")
  for registry in "${registries[@]}"; do
    info "正在从 $registry 安装最新的 @napuketto/cli ……"
    if (cd "$stage" && run_logged "$NODE_DIR/bin/npm" install --ignore-scripts --no-audit --no-fund --save-exact --registry="$registry" @napuketto/cli@latest); then
      if [[ -s $stage/node_modules/@napuketto/cli/dist/index.mjs ]]; then
        NAPU_STAGE=$stage
        ok "Napuketto $(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$stage/node_modules/@napuketto/cli/package.json") 下载完成。"
        return 0
      fi
    fi
    warn "这个 npm 镜像安装失败，换下一个镜像。"
    rm -rf "$stage/node_modules" "$stage/package-lock.json"
  done
  return 1
}

install_napuketto_packages() {
  local stage=$NAPU_STAGE
  find "$stage/node_modules" -type f \( -name '*.so' -o -name '*.dll' -o -name '*.dylib' -o -name '*.node' \) -path '*stub*' -delete 2>/dev/null || true
  rm -rf "$NAPU/node_modules"
  mv "$stage/node_modules" "$NAPU/node_modules"
  cp "$stage/package.json" "$NAPU/package.json"
  if [[ -f $stage/package-lock.json ]]; then cp "$stage/package-lock.json" "$NAPU/package-lock.json"; fi
  rm -rf "$stage"
  printf 'registry=%s\n' "$NPM_REGISTRY_DEFAULT" > "$NAPU/.npmrc"
}

build_stub() {
  info "正在编译开源 stub（libnapuketto_stub.so）……"
  run_logged make -C "$SOURCE_DIR/napuketto/stub" clean || true
  if ! run_logged make -C "$SOURCE_DIR/napuketto/stub"; then
    err "编译 stub 失败。"
    return 1
  fi
  run_logged make -C "$SOURCE_DIR/napuketto/stub" check || warn "stub 符号检查未通过，请查看日志。"
  install -d -m 0755 "$NAPU/stub"
  install -m 0755 -o root -g root "$SOURCE_DIR/napuketto/stub/libnapuketto_stub.so" "$NAPU/stub/libnapuketto_stub.so"
  run_logged make -C "$SOURCE_DIR/napuketto/stub" clean || true
  ok "开源 stub 已安装到 $NAPU/stub/libnapuketto_stub.so"
  return 0
}

apply_image_patch() {
  if [[ $OPT_PATCH != 1 ]]; then info "按设置跳过入站图片补丁。"; return 0; fi
  local patch_file adapter version target
  patch_file=$(find "$SOURCE_DIR/napuketto/patches" -name 'napuketto-adapter-*-inbound-images.patch' | head -1)
  if [[ -z $patch_file ]]; then warn "没有找到入站图片补丁文件。"; return 0; fi
  adapter="$NAPU/node_modules/@napuketto/adapter"
  version=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$adapter/package.json" 2>/dev/null || echo unknown)
  target=$(sed -n 's|^+++ b/||p' "$patch_file" | head -1)
  if [[ -f $NAPU/$target ]] && grep -q 'DSBOT_IMAGE_DIR' "$NAPU/$target"; then
    ok "入站图片补丁已经应用过。"
    return 0
  fi
  if [[ $version != 1.0.1 ]]; then
    warn "当前 @napuketto/adapter 版本为 $version，补丁针对 1.0.1，将尝试应用。"
  fi
  if (cd "$NAPU" && run_logged patch -p1 --forward --dry-run -i "$patch_file"); then
    if (cd "$NAPU" && run_logged patch -p1 --forward --no-backup-if-mismatch -i "$patch_file"); then
      ok "入站图片补丁已应用。"
      return 0
    fi
  fi
  warn "入站图片补丁未能应用（可能 Napuketto 版本已变化）。面板仍可使用，只是插件可能收不到部分图片。"
  return 0
}

qq_candidates() {
  python3 - "$NAPU/node_modules/@napuketto/loader/releases.json" "$ARCH" <<'PY'
import json, sys, re
data = json.load(open(sys.argv[1]))
arch = sys.argv[2]
items = []
for x in data.get("known", []):
    if x.get("platform") == "linux" and x.get("arch") == arch and str(x.get("url", "")).endswith(".deb"):
        items.append(x)
def key(x):
    return tuple(int(n) for n in re.split(r"[.-]", x["version"]))
for x in sorted(items, key=key, reverse=True):
    print(x["version"], x["url"].replace("/QQNTV2/", "/qqntv2/"), x.get("sha256", ""))
PY
  local page url ver pattern
  page=$(curl -fsSL --connect-timeout 10 --max-time 30 https://im.qq.com/rainbow/linuxQQDownload/ 2>/dev/null || true)
  if [[ -n $page ]]; then
    if [[ $ARCH == arm64 ]]; then
      pattern='"armDownloadUrl":{[^}]*}'
      url=$(printf '%s' "$page" | grep -o "$pattern" | grep -o 'https://[^"]*_arm64_[^"]*\.deb' | head -1)
    else
      pattern='"x64DownloadUrl":{[^}]*}'
      url=$(printf '%s' "$page" | grep -o "$pattern" | grep -o 'https://[^"]*_amd64_[^"]*\.deb' | head -1)
    fi
    if [[ -n $url ]]; then
      ver=$(printf '%s' "$url" | sed -E 's|.*/QQ_([0-9.]+)_.*|\1|')
      echo "$ver $url -"
    fi
  fi
}

extract_deb() {
  local deb=$1 dest=$2 tmp data
  mkdir -p "$dest"
  if command -v dpkg-deb > /dev/null; then
    dpkg-deb -x "$deb" "$dest" >> "$LOG_FILE" 2>&1 && return 0
  fi
  tmp="$WORK_DIR/debx"
  rm -rf "$tmp" && mkdir -p "$tmp"
  (cd "$tmp" && ar x "$deb") >> "$LOG_FILE" 2>&1 || return 1
  data=$(find "$tmp" -name 'data.tar*' | head -1)
  [[ -n $data ]] || return 1
  tar -xf "$data" -C "$dest" >> "$LOG_FILE" 2>&1
}

QQ_VERSION=""
install_qq() {
  local version url sha current="" list target pkgver stage dest f lower
  if [[ -f /etc/napuketto/qq.env ]]; then
    current=$(sed -nE 's|^NAPUKETTO_QQ_FILES=.*/linux-[a-z0-9]+/([0-9][0-9.-]*)/?$|\1|p' /etc/napuketto/qq.env | head -1)
  fi
  list=$(qq_candidates)
  if [[ -z $list ]]; then err "无法获取 Linux QQ 的版本列表。"; return 1; fi
  info "可下载的 Linux QQ 版本（从新到旧）："
  printf '%s\n' "$list" | awk '{ print "    " $1 }' | awk '!seen[$0]++'
  while read -r version url sha; do
    [[ -z $version ]] && continue
    target="$NAPU_DATA/qq-files/linux-$ARCH/$version"
    if [[ -f $target/versions/$version/resources/app/wrapper.node ]]; then
      ok "Linux QQ $version 已存在。"
      QQ_VERSION=$version
      return 0
    fi
    info "正在从腾讯 CDN 下载 Linux QQ $version ……"
    if ! download "$url" "$WORK_DIR/qq.deb" 1800; then
      warn "下载 QQ $version 失败，尝试下一个版本。"
      continue
    fi
    if [[ $sha != - && -n $sha ]]; then
      if [[ $(sha256sum "$WORK_DIR/qq.deb" | awk '{ print $1 }') != "$sha" ]]; then
        warn "QQ $version 校验失败，尝试下一个版本。"
        continue
      fi
    fi
    pkgver=$(dpkg-deb -f "$WORK_DIR/qq.deb" Version 2>/dev/null || true)
    if [[ -n $pkgver ]]; then version=$pkgver; fi
    target="$NAPU_DATA/qq-files/linux-$ARCH/$version"
    if [[ -f $target/versions/$version/resources/app/wrapper.node ]]; then
      ok "Linux QQ $version 已存在。"
      QQ_VERSION=$version
      return 0
    fi
    rm -rf "$WORK_DIR/qqx"
    if ! extract_deb "$WORK_DIR/qq.deb" "$WORK_DIR/qqx"; then
      warn "解压 QQ 安装包失败，尝试下一个版本。"
      continue
    fi
    local appdir="$WORK_DIR/qqx/opt/QQ/resources/app"
    if [[ ! -f $appdir/wrapper.node ]]; then warn "QQ 安装包中没有找到 wrapper.node。"; continue; fi
    stage="$NAPU_DATA/qq-files/.stage-$version"
    rm -rf "$stage"
    dest="$stage/versions/$version/resources/app"
    mkdir -p "$dest"
    while IFS= read -r f; do
      lower=${f,,}
      case "$lower" in
        *.node|*.so|*.so.*|cacert.pem|package.json|application.json) cp -p "$appdir/$f" "$dest/" ;;
      esac
    done < <(find "$appdir" -maxdepth 1 -type f -printf '%f\n')
    if [[ -d $appdir/sharp-lib ]]; then cp -a "$appdir/sharp-lib" "$dest/"; fi
    if [[ ! -f $dest/wrapper.node ]]; then warn "提取 QQ 文件失败。"; rm -rf "$stage"; continue; fi
    rm -rf "$target"
    mkdir -p "$(dirname "$target")"
    mv "$stage" "$target"
    chown -R root:root "$NAPU_DATA/qq-files"
    chmod -R a+rX,go-w "$NAPU_DATA/qq-files"
    QQ_VERSION=$version
    ok "Linux QQ $version 已安装到 $target"
    rm -rf "$WORK_DIR/qqx" "$WORK_DIR/qq.deb"
    return 0
  done <<< "$list"
  if [[ -n $current && -f $NAPU_DATA/qq-files/linux-$ARCH/$current/versions/$current/resources/app/wrapper.node ]]; then
    warn "无法下载新版 QQ，继续使用已安装的 QQ $current。"
    QQ_VERSION=$current
    return 0
  fi
  return 1
}

setup_napuketto_users() {
  getent group napuketto > /dev/null || groupadd --system napuketto
  id napuketto > /dev/null 2>&1 || useradd --system --gid napuketto --home-dir "$NAPU_DATA" --shell /usr/sbin/nologin napuketto
  install -d -m 0755 -o napuketto -g napuketto "$NAPU_DATA"
  install -d -m 0700 /etc/napuketto/accounts
  install -d -m 0755 "$SHARED" "$SHARED/qq-images"
  chown napuketto:napuketto "$SHARED" "$SHARED/qq-images"
  chmod 0755 "$SHARED" "$SHARED/qq-images"
}

step_napuketto() {
  step 6 "安装 Napuketto 和 Linux QQ" "安装最新 Napuketto、编译开源 stub、应用入站图片补丁，并从腾讯 CDN 下载最新 Linux QQ。"
  choose_napuketto
  if [[ $INSTALL_NAPUKETTO == no ]]; then
    if napuketto_installed; then
      ok "按选择跳过，已检测到现有的 Napuketto 和 QQ 配置。"
    else
      warn "按选择跳过，但没有检测到完整的 Napuketto 安装。面板安装后可能无法登录 QQ。"
      confirm "是否继续？" n || die "已取消安装。"
    fi
    install -d -m 0755 "$SHARED" "$SHARED/qq-images"
    if id napuketto > /dev/null 2>&1; then chown napuketto:napuketto "$SHARED" "$SHARED/qq-images"; fi
    return 0
  fi
  setup_napuketto_users
  install -d -m 0755 -o root -g root "$NAPU"
  while true; do
    if napuketto_installed && ((INTERACTIVE)) && [[ $MODE_EFFECTIVE == install ]]; then
      info "检测到已安装的 Napuketto。"
      if ! confirm "是否重新安装或更新 Napuketto 到最新版本？" n; then break; fi
    fi
    if npm_install_napuketto; then
      install_napuketto_packages
      break
    fi
    err "安装 Napuketto 失败。"
    hint "请查看日志 $LOG_FILE 末尾的 npm 报错，或检查能否访问 registry.npmmirror.com 。"
    retry_prompt "安装 Napuketto" && continue
    die "Napuketto 安装失败。" "检查网络后重新运行脚本。"
  done
  while ! build_stub; do
    retry_prompt "编译 stub" && continue
    die "编译 stub 失败。" "请确认 gcc 和 make 已安装。"
  done
  apply_image_patch
  while ! install_qq; do
    err "下载或安装 Linux QQ 失败。"
    hint "请检查能否访问腾讯 CDN qqdl.gtimg.cn 。"
    retry_prompt "安装 Linux QQ" && continue
    die "Linux QQ 安装失败。" "检查网络后重新运行脚本。"
  done
  printf 'NAPUKETTO_QQ_FILES=%s/qq-files/linux-%s/%s\n' "$NAPU_DATA" "$ARCH" "$QQ_VERSION" > /etc/napuketto/qq.env
  chmod 0644 /etc/napuketto/qq.env
  chown -R root:root "$NAPU"
  chmod -R go-w "$NAPU"
  ok "Napuketto 和 Linux QQ 准备完成。"
}

# ---------- 步骤 7：面板设置 ----------
PANEL_PORT=8080
PANEL_BIND=0.0.0.0
ADMIN_PASSWORD=""
PASSWORD_SET_BY_USER=0
OPEN_FIREWALL=no
FIREWALL_KIND=""

valid_port() { [[ $1 =~ ^[0-9]+$ ]] && ((10#$1 >= 1024 && 10#$1 <= 65535)); }
valid_bind() { [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ || $1 == :: || $1 =~ ^[0-9a-fA-F:]+$ ]]; }

current_env() {
  [[ -f $ETC_PANEL/panel.env ]] || return 0
  sed -nE "s/^$1=(.*)$/\1/p" "$ETC_PANEL/panel.env" | head -1
}

step_settings() {
  step 7 "设置面板" "选择面板端口、监听地址和管理员密码，并决定是否在防火墙中放行端口。"
  local def_port def_bind p1
  def_port=$(current_env DSBOT_PORT); [[ -z $def_port ]] && def_port=8080
  def_bind=$(current_env DSBOT_BIND); [[ -z $def_bind ]] && def_bind=0.0.0.0
  PANEL_PORT=${OPT_PORT:-$def_port}
  PANEL_BIND=${OPT_BIND:-$def_bind}
  if ((INTERACTIVE)); then
    while true; do
      ask "面板端口" "$PANEL_PORT"
      if valid_port "$REPLY_VALUE"; then
        if port_in_use "$REPLY_VALUE" && ! { panel_installed && [[ $REPLY_VALUE == "$def_port" ]]; }; then
          warn "端口 $REPLY_VALUE 已被其他程序占用，请换一个端口。"
          continue
        fi
        PANEL_PORT=$REPLY_VALUE; break
      fi
      warn "端口应为 1024 到 65535 之间的数字。"
    done
    local bind_default=1
    if [[ $PANEL_BIND == 127.0.0.1 ]]; then bind_default=2; fi
    menu "选择监听地址" "$bind_default" \
      "0.0.0.0：允许通过服务器 IP 访问（请配合防火墙或安全组使用）" \
      "127.0.0.1：只允许本机访问，通过 SSH 隧道访问（更安全）"
    if ((MENU_CHOICE == 2)); then PANEL_BIND=127.0.0.1; else PANEL_BIND=0.0.0.0; fi
  fi
  valid_port "$PANEL_PORT" || die "端口无效：$PANEL_PORT" "端口应为 1024 到 65535 之间的数字。"
  valid_bind "$PANEL_BIND" || die "监听地址无效：$PANEL_BIND"

  if [[ -f $DATA/admin.json ]]; then
    info "已存在管理员密码，保持不变。"
  elif [[ -n $OPT_PASSWORD ]]; then
    ADMIN_PASSWORD=$OPT_PASSWORD
    PASSWORD_SET_BY_USER=1
  elif ((INTERACTIVE)); then
    menu "设置管理员密码" 1 "自动生成随机密码，保存到 $PASSWORD_FILE（推荐）" "自己输入密码"
    if ((MENU_CHOICE == 2)); then
      while true; do
        ask_secret "请输入密码（至少 8 位，输入时不显示）"
        p1=$REPLY_VALUE
        ask_secret "请再输入一次"
        if ((${#p1} < 8)); then warn "密码至少 8 位。"; continue; fi
        if [[ $p1 != "$REPLY_VALUE" ]]; then warn "两次输入不一致，请重新输入。"; continue; fi
        ADMIN_PASSWORD=$p1; PASSWORD_SET_BY_USER=1; break
      done
    fi
  fi
  if [[ -n $ADMIN_PASSWORD ]] && ((${#ADMIN_PASSWORD} < 8 || ${#ADMIN_PASSWORD} > 1024)); then
    die "管理员密码长度应为 8 至 1024 位。"
  fi

  local fw=""
  if command -v ufw > /dev/null && LC_ALL=C ufw status 2>/dev/null | grep -q '^Status: active'; then fw=ufw
  elif command -v firewall-cmd > /dev/null && firewall-cmd --state 2>/dev/null | grep -q running; then fw=firewalld
  fi
  FIREWALL_KIND=$fw
  if [[ -n $OPT_FIREWALL ]]; then
    OPEN_FIREWALL=$OPT_FIREWALL
  elif [[ -n $fw && $PANEL_BIND != 127.0.0.1 ]] && ((INTERACTIVE)); then
    if confirm "检测到防火墙（$fw）正在运行，是否放行面板端口 $PANEL_PORT？" n; then OPEN_FIREWALL=yes; fi
  fi
  say ""
  info "面板端口：$PANEL_PORT"
  info "监听地址：$PANEL_BIND"
  if [[ -f $DATA/admin.json ]]; then info "管理员密码：保持现有密码"
  elif ((PASSWORD_SET_BY_USER)); then info "管理员密码：使用你设置的密码"
  else info "管理员密码：自动生成，保存在 $PASSWORD_FILE"; fi
  if [[ $OPEN_FIREWALL == yes ]]; then info "防火墙：放行 $PANEL_PORT/tcp"; else info "防火墙：不修改"; fi
  if ((INTERACTIVE)); then confirm "以上设置是否正确？开始安装面板" y || die "已取消安装。" "重新运行脚本即可再次选择。"; fi
}

# ---------- 步骤 8：安装面板 ----------
copy_panel_files() {
  local src=$SOURCE_DIR file
  install -d -m 0755 "$APP" /usr/local/libexec/dsbot-panel /usr/local/lib/napuketto
  install -d -m 0755 -o root -g root "$APP/plugins"
  while IFS= read -r -d '' file; do
    install -Dm0644 "$src/$file" "$APP/$file"
  done < <(cd "$src" && find sdk/js sdk/python -type f ! -path '*/__pycache__/*' -print0)
  rm -rf -- "$APP/bundled-plugins"
  for dir in napuketto/patches napuketto/stub; do
    [[ -d $src/$dir ]] || continue
    while IFS= read -r -d '' file; do
      install -Dm0644 "$src/$file" "$APP/$file" || return 1
    done < <(cd "$src" && find "$dir" -type f ! -name '*.so' -print0)
  done
  while IFS= read -r file; do
    if [[ -f $src/$file ]]; then install -Dm0644 "$src/$file" "$APP/$file"; fi
  done < <(cd "$src" && { echo package.json; find server -name '*.js'; echo public/index.html; find public/assets public/js public/css -type f 2>/dev/null; })
  install -m 0755 "$src/helper/dsbot-panel-helper" /usr/local/libexec/dsbot-panel/helper
  if [[ $PYTHON_BIN != /usr/bin/python3 ]]; then
    sed -i "1s|^#!.*|#!$PYTHON_BIN -I|" /usr/local/libexec/dsbot-panel/helper
  fi
  install -m 0755 "$src/systemd/napuketto-run" /usr/local/lib/napuketto/run
  install -m 0644 "$src"/systemd/*.service /etc/systemd/system/
  setup_credential_compat
  visudo -cf "$src/sudoers/dsbot-panel" >> "$LOG_FILE" 2>&1 || return 1
  install -m 0440 "$src/sudoers/dsbot-panel" /etc/sudoers.d/dsbot-panel
}

step_panel() {
  step 8 "安装并启动面板" "复制面板文件、安装 systemd 服务并启动。不会安装任何插件。"
  local tool d
  for tool in curl sudo visudo journalctl setpriv systemctl; do
    command -v "$tool" > /dev/null || die "缺少 $tool" "请安装后重新运行脚本。"
  done
  if ! id napuketto > /dev/null 2>&1; then
    warn "没有 napuketto 用户，正在创建，以便面板服务可以安装。"
    setup_napuketto_users
  fi
  for d in "$NAPU" "$NODE_DIR"; do
    [[ -d $d ]] || continue
    if [[ -n $(find -H "$d" \( ! -user root -o \( ! -type l -perm /022 \) \) -print -quit) ]]; then
      warn "$d 的属主或写权限不符合面板要求，正在修正为 root 所有且其他用户不可写。"
      chown -R root:root "$d"; chmod -R go-w "$d"
    fi
  done
  if ! id dsbot-panel > /dev/null 2>&1; then
    useradd --system --user-group --home-dir "$DATA" --shell /usr/sbin/nologin dsbot-panel
  fi
  if getent group systemd-journal > /dev/null; then usermod -aG systemd-journal dsbot-panel; fi
  install -d -m 0700 -o dsbot-panel -g dsbot-panel "$DATA"
  install -d -m 0700 /etc/napuketto/accounts "$ETC_PANEL"
  copy_panel_files || die "安装面板文件失败。" "请查看日志。"
  saved_plugin_mirrors=""
  if [[ -f "$ETC_PANEL/panel.env" ]]; then saved_plugin_mirrors=$(grep '^DSBOT_PLUGIN_GITHUB_MIRRORS=' "$ETC_PANEL/panel.env" | tail -n 1 || true); fi
  printf 'DSBOT_PORT=%s\nDSBOT_BIND=%s\n' "$PANEL_PORT" "$PANEL_BIND" > "$ETC_PANEL/panel.env"
  if [[ -n $saved_plugin_mirrors ]]; then printf '%s\n' "$saved_plugin_mirrors" >> "$ETC_PANEL/panel.env"; fi
  chmod 0644 "$ETC_PANEL/panel.env"
  if [[ ! -e $DATA/admin.json ]]; then
    umask 077
    if [[ -n $ADMIN_PASSWORD ]]; then
      printf '%s\n' "$ADMIN_PASSWORD" > "$WORK_DIR/pw"
    else
      "$NODE_DIR/bin/node" -e "process.stdout.write(require('node:crypto').randomBytes(18).toString('base64url') + '\n')" > "$PASSWORD_FILE"
      cp "$PASSWORD_FILE" "$WORK_DIR/pw"
    fi
    umask 022
    if [[ -n $ADMIN_PASSWORD ]]; then
      (cd "$APP" && sudo -u dsbot-panel "$NODE_DIR/bin/node" --input-type=module -e "import {setPassword} from './server/auth.js';import {readFileSync} from 'node:fs';setPassword(readFileSync(0,'utf8').trim(),false)" < "$WORK_DIR/pw") >> "$LOG_FILE" 2>&1 || die "设置管理员密码失败。"
    else
      (cd "$APP" && sudo -u dsbot-panel "$NODE_DIR/bin/node" --input-type=module -e "import {setPassword} from './server/auth.js';import {readFileSync} from 'node:fs';setPassword(readFileSync(0,'utf8').trim(),true)" < "$WORK_DIR/pw") >> "$LOG_FILE" 2>&1 || die "设置管理员密码失败。"
      chmod 600 "$PASSWORD_FILE"
      ok "已生成初始管理员密码，保存在 $PASSWORD_FILE"
    fi
    rm -f "$WORK_DIR/pw"
  fi
  if [[ -n $(find "$APP/plugins" -mindepth 2 -maxdepth 2 -name manifest.json -print -quit 2>/dev/null) ]]; then
    info "正在检查已安装插件的 Python 依赖，首次安装可能需要几分钟……"
    local deps_rc=0
    /usr/local/libexec/dsbot-panel/helper plugin-deps-repair > "$WORK_DIR/plugin-deps.log" 2>&1 || deps_rc=1
    cat "$WORK_DIR/plugin-deps.log" >> "$LOG_FILE"
    python3 - "$WORK_DIR/plugin-deps.log" <<'PY'
import json, sys
for line in open(sys.argv[1], encoding='utf8', errors='replace'):
    try:
        item = json.loads(line)
    except ValueError:
        print('  ' + line.rstrip())
        continue
    if item.get('detail'):
        print('  ' + str(item['detail']))
    for problem in item.get('problems', []):
        print('  [注意] ' + str(problem))
PY
    if (( deps_rc != 0 )); then
      warn "部分插件的 Python 依赖未能安装，请查看日志 $LOG_FILE，处理后重新运行升级命令或重新安装对应插件。"
    fi
  fi
  systemctl daemon-reload >> "$LOG_FILE" 2>&1
  systemctl enable dsbot-panel.service >> "$LOG_FILE" 2>&1 || warn "设置开机启动失败。"
  systemctl restart dsbot-panel.service >> "$LOG_FILE" 2>&1 || true
  if [[ $OPEN_FIREWALL == yes ]]; then
    case "$FIREWALL_KIND" in
      ufw) run_logged ufw allow "$PANEL_PORT/tcp" && ok "已在 ufw 中放行 $PANEL_PORT/tcp" ;;
      firewalld) run_logged firewall-cmd --permanent --add-port="$PANEL_PORT/tcp" && run_logged firewall-cmd --reload && ok "已在 firewalld 中放行 $PANEL_PORT/tcp" ;;
      *) warn "没有检测到正在运行的 ufw 或 firewalld，未修改防火墙。" ;;
    esac
  fi
  ok "面板服务已启动。"
}

# ---------- 步骤 9：检查与总结 ----------
health_host() {
  case "$PANEL_BIND" in
    0.0.0.0) echo 127.0.0.1 ;;
    ::) echo '[::1]' ;;
    *:*) echo "[$PANEL_BIND]" ;;
    *) echo "$PANEL_BIND" ;;
  esac
}

step_verify() {
  step 9 "检查安装结果" "确认面板服务正常运行，网页可以打开。"
  local host url i healthy=0 wrapper plugins
  host=$(health_host)
  url="http://$host:$PANEL_PORT"
  for ((i = 0; i < 20; i++)); do
    if curl -fsS --noproxy '*' --max-time 3 "$url/api/health" > /dev/null 2>&1; then healthy=1; break; fi
    sleep 1
  done
  if ((healthy)); then ok "面板健康检查通过。"; else
    err "面板没有响应。"
    hint "查看状态：systemctl status dsbot-panel"
    hint "查看日志：journalctl -u dsbot-panel -n 50"
  fi
  if curl -fsS --noproxy '*' --max-time 5 "$url/" 2>/dev/null | grep -qi '<html'; then ok "面板网页可以打开。"; else warn "面板网页检查未通过。"; fi
  if [[ $INSTALL_NAPUKETTO == yes ]] || napuketto_installed; then
    if [[ -s $NAPU/stub/libnapuketto_stub.so ]]; then ok "开源 stub 已就位。"; else warn "没有找到 stub。"; fi
    if [[ -z $QQ_VERSION && -f /etc/napuketto/qq.env ]]; then
      QQ_VERSION=$(sed -nE 's|^NAPUKETTO_QQ_FILES=.*/linux-[a-z0-9]+/([0-9][0-9.-]*)/?$|\1|p' /etc/napuketto/qq.env | head -1)
    fi
    if [[ -n $QQ_VERSION ]]; then
      wrapper="$NAPU_DATA/qq-files/linux-$ARCH/$QQ_VERSION/versions/$QQ_VERSION/resources/app/wrapper.node"
      if [[ -f $wrapper ]]; then
        # wrapper.node 依赖 QQ 进程自身提供的符号，单独用 Node.js 加载会误报 undefined symbol。
        # 这里只检查它依赖的共享库是否都能找到。
        local missing
        missing=$(LD_LIBRARY_PATH="$(dirname "$wrapper")" ldd "$wrapper" 2>/dev/null | awk '/not found/ { print $1 }' | sort -u | tr '
' ' ')
        if [[ -z ${missing// /} ]]; then
          ok "QQ 组件依赖的系统库齐全。"
        else
          warn "QQ 组件缺少系统库：$missing 请安装这些库后重启账号服务。"
        fi
      fi
    fi
  fi
  plugins=$(find "$APP/plugins" -mindepth 1 -maxdepth 1 2>/dev/null | wc -l)
  info "已安装插件数量：$plugins（面板默认不安装插件）"
  summary "$url" "$healthy"
  ((healthy))
}

server_ip() {
  hostname -I 2>/dev/null | awk '{ print $1 }'
}

summary() {
  local url=$1 healthy=$2 ip
  ip=$(server_ip)
  say ""
  say "${C_GREEN}${C_BOLD}================ 安装结果 ================${C_OFF}"
  if ((healthy)); then say "  面板状态：运行中"; else say "  面板状态：未通过检查，请查看日志"; fi
  if [[ $PANEL_BIND == 127.0.0.1 ]]; then
    say "  面板地址：$url （仅本机可访问）"
    say "  远程访问：在自己电脑上运行 ssh -L $PANEL_PORT:127.0.0.1:$PANEL_PORT 用户名@服务器地址"
    say "            然后在浏览器打开 http://127.0.0.1:$PANEL_PORT"
  else
    say "  面板地址：http://${ip:-服务器IP}:$PANEL_PORT"
    say "  本机地址：$url"
  fi
  if [[ -f $PASSWORD_FILE ]]; then
    say "  管理员密码：保存在 $PASSWORD_FILE （运行 sudo cat $PASSWORD_FILE 查看，登录后请立即修改并删除该文件）"
  elif ((PASSWORD_SET_BY_USER)); then
    say "  管理员密码：你设置的密码"
  else
    say "  管理员密码：使用之前设置的密码"
  fi
  if [[ -n $QQ_VERSION ]]; then say "  Linux QQ：$QQ_VERSION"; fi
  say ""
  say "  下一步：打开面板并登录，在「账号总览」添加 QQ 号，启动账号后用手机 QQ 扫码登录。"
  say "  面板默认不安装插件，可在「插件管理」中按需安装。"
  say ""
  say "  常用命令："
  say "    查看面板状态：  systemctl status dsbot-panel"
  say "    重启面板：      systemctl restart dsbot-panel"
  say "    查看面板日志：  journalctl -u dsbot-panel -f"
  say "    查看账号日志：  journalctl -u napuketto@QQ号 -f"
  say "    升级或卸载：    重新运行本脚本，在菜单中选择"
  say "  安装日志：$LOG_FILE"
  say "${C_GREEN}${C_BOLD}==========================================${C_OFF}"
}

# systemd 247 之前（例如 Ubuntu 20.04 的 systemd 245）不支持 LoadCredential，
# 账号配置无法通过凭证目录交给 napuketto@ 服务。此时安装兼容处理：
# 由 root 在服务启动前把账号配置复制到该服务专用的运行目录。
setup_credential_compat() {
  local ver dropin=/etc/systemd/system/napuketto@.service.d/legacy-credentials.conf
  ver=$(systemctl --version 2>/dev/null | awk 'NR == 1 { print $2 }')
  if [[ $ver =~ ^[0-9]+$ ]] && ((ver >= 247)); then
    rm -f "$dropin" /usr/local/lib/napuketto/prep-credentials /usr/local/lib/napuketto/run-credentials
    rmdir /etc/systemd/system/napuketto@.service.d 2>/dev/null || true
    return 0
  fi
  install -d -m 0755 /etc/systemd/system/napuketto@.service.d
  cat > /usr/local/lib/napuketto/prep-credentials <<'EOF'
#!/bin/sh
# 兼容 systemd 247 之前的版本：准备账号配置
set -eu
install -d -m 0700 -o napuketto -g napuketto "/run/napuketto-cred-$1"
install -m 0400 -o napuketto -g napuketto "/etc/napuketto/accounts/$1.toml" "/run/napuketto-cred-$1/napuketto.toml"
EOF
  cat > /usr/local/lib/napuketto/run-credentials <<'EOF'
#!/bin/sh
# 兼容 systemd 247 之前的版本：指定凭证目录后启动
export CREDENTIALS_DIRECTORY="/run/napuketto-cred-$1"
exec /usr/local/lib/napuketto/run "$@"
EOF
  chmod 0755 /usr/local/lib/napuketto/prep-credentials /usr/local/lib/napuketto/run-credentials
  cat > "$dropin" <<'EOF'
[Service]
ExecStartPre=+/usr/local/lib/napuketto/prep-credentials %i
ExecStart=
ExecStart=/usr/local/lib/napuketto/run-credentials %i
EOF
  chmod 0644 "$dropin"
  info "当前 systemd $ver 不支持 LoadCredential，已安装兼容处理，扫码登录不受影响。"
}

# ---------- 卸载 ----------
do_uninstall() {
  STEP_TOTAL=2
  step 1 "卸载 DSBot-Panel" "停止并删除面板服务和程序文件。"
  if ! panel_installed && ! napuketto_installed; then warn "没有检测到已安装的面板。"; fi
  local purge=$OPT_PURGE u
  if ((INTERACTIVE)); then
    menu "卸载方式" 1 "卸载程序，保留面板数据、账号配置和已安装插件" "彻底卸载，同时删除所有数据和配置"
    if ((MENU_CHOICE == 2)); then purge=1; fi
    confirm "确定要卸载吗？" n || die "已取消卸载。"
  fi
  for u in $(systemctl list-units --all --plain --no-legend 'napuketto@*' 2>/dev/null | awk '{ print $1 }'); do
    systemctl disable --now "$u" >> "$LOG_FILE" 2>&1 || true
  done
  systemctl disable --now dsbot-panel.service >> "$LOG_FILE" 2>&1 || true
  rm -f /etc/systemd/system/dsbot-panel.service /etc/systemd/system/dsbot-plugin@.service /etc/systemd/system/napuketto@.service
  rm -rf /etc/systemd/system/napuketto@.service.d
  rm -f /etc/sudoers.d/dsbot-panel
  rm -rf "$APP" /usr/local/libexec/dsbot-panel /usr/local/lib/napuketto
  systemctl daemon-reload >> "$LOG_FILE" 2>&1 || true
  if ((purge)); then
    rm -rf "$DATA" "$ETC_PANEL" "$NAPU" "$NAPU_DATA" "$SHARED" /etc/napuketto "$PASSWORD_FILE"
    userdel dsbot-panel > /dev/null 2>&1 || true
    ok "已彻底卸载，并删除数据和配置。"
  else
    ok "已卸载程序。数据保留在 $DATA ，账号配置保留在 /etc/napuketto 。"
  fi
  info "Node.js（$NODE_DIR）和系统软件源的修改没有删除。"
  if [[ -f $STATE_DIR/sources-backup ]]; then
    info "如需恢复原软件源，备份位于：$(cat "$STATE_DIR/sources-backup")"
  fi
  step 2 "完成" ""
}

# ---------- 主流程 ----------
MODE_EFFECTIVE=install
banner() {
  say ""
  say "${C_BOLD}============================================${C_OFF}"
  say "${C_BOLD}   DSBot-Panel 中文一键安装脚本 v$SCRIPT_VERSION${C_OFF}"
  say "${C_BOLD}============================================${C_OFF}"
  say "  本脚本会一步一步引导你完成安装，每一步都可以确认或修改。"
  say "  直接按回车表示接受方括号中的默认选项。"
  say "  所有下载都优先使用国内镜像。安装日志：$LOG_FILE"
  if ((!INTERACTIVE)); then say "  当前为非交互模式，全部使用默认值或环境变量。"; fi
}

choose_mode() {
  if [[ -n $MODE ]]; then
    MODE_EFFECTIVE=$MODE
  elif panel_installed; then
    if ((INTERACTIVE)); then
      menu "检测到已安装的 DSBot-Panel，请选择操作" 1 "升级到最新版本（保留数据和配置）" "重新安装程序文件（保留数据和配置）" "卸载" "退出"
      case $MENU_CHOICE in
        1) MODE_EFFECTIVE=upgrade ;;
        2) MODE_EFFECTIVE=reinstall ;;
        3) MODE_EFFECTIVE=uninstall ;;
        *) say "已退出。"; exit 0 ;;
      esac
    else
      MODE_EFFECTIVE=upgrade
    fi
  elif ((INTERACTIVE)); then
    menu "请选择操作" 1 "安装 DSBot-Panel（推荐）" "卸载" "退出"
    case $MENU_CHOICE in
      1) MODE_EFFECTIVE=install ;;
      2) MODE_EFFECTIVE=uninstall ;;
      *) say "已退出。"; exit 0 ;;
    esac
  else
    MODE_EFFECTIVE=install
  fi
  case "$MODE_EFFECTIVE" in
    install|upgrade|reinstall|uninstall) ;;
    *) die "未知模式：$MODE_EFFECTIVE" ;;
  esac
  log "MODE $MODE_EFFECTIVE"
}

main() {
  banner
  choose_mode
  if [[ $MODE_EFFECTIVE == uninstall ]]; then do_uninstall; exit 0; fi
  if [[ $MODE_EFFECTIVE != install ]] && ! panel_installed; then
    warn "没有检测到已安装的面板，将按全新安装处理。"
  fi
  if [[ $OPT_NAPUKETTO == no ]]; then INSTALL_NAPUKETTO=no; fi
  step_check
  step_sources
  step_deps
  step_node
  step_source
  step_napuketto
  step_settings
  step_panel
  step_verify
}

main
