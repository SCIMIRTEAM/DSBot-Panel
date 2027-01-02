#!/bin/bash
set -euo pipefail
umask 022
cd "$(dirname "$(realpath "$0")")"
die() { echo "$*" >&2; exit 1; }
[[ $EUID == 0 ]] || die '请用 root 执行安装'
port=8080
bind=0.0.0.0
password_file=/root/dsbot-panel.initial
open_ufw=false
while (($#)); do
  case "$1" in
    --port) port=${2:?}; shift 2 ;;
    --bind) bind=${2:?}; shift 2 ;;
    --init-password-file) password_file=${2:?}; shift 2 ;;
    --open-ufw) open_ufw=true; shift ;;
    *) die "未知参数 $1" ;;
  esac
done
[[ $port =~ ^[1-9][0-9]{3,4}$ ]] && ((port >= 1024 && port <= 65535)) || die '端口应为 1024–65535'
python3 -I -c 'import ipaddress,sys,tomllib; ipaddress.ip_address(sys.argv[1]); assert "%" not in sys.argv[1]' "$bind"
[[ $password_file == /* ]] || die '请指定密码文件绝对路径'
node=/opt/node24/bin/node
app=/opt/dsbot-panel
data=/var/lib/dsbot-panel
for tool in curl sudo visudo journalctl nm setpriv systemctl "$node" /opt/node24/bin/npm; do
  command -v "$tool" >/dev/null || die "缺少 $tool"
done
id napuketto >/dev/null
for file in /etc/napuketto/qq.env /opt/napuketto/{stub/libnapuketto_stub.so,node_modules/@napuketto/cli/dist/index.mjs,package.json,package-lock.json}; do
  [[ -s $file ]] || die "缺少 $file"
done
# Never execute CLI code as root from service-writable installations.
for dir in /opt/napuketto /opt/node24; do
  [[ -z $(find -H "$dir" \( ! -user root -o \( ! -type l -perm /022 \) \) -print -quit) ]] || die "请检查 $dir 的属主及写权限"
done
if ! id dsbot-panel &>/dev/null; then
  useradd --system --user-group --home-dir "$data" --shell /usr/sbin/nologin dsbot-panel
fi
usermod -aG systemd-journal dsbot-panel
install -d -m 0700 -o dsbot-panel -g dsbot-panel "$data"
install -d -m 0700 /etc/{napuketto/accounts,dsbot-panel}
install -d -m 0755 "$app" /usr/local/libexec/dsbot-panel /usr/local/lib/napuketto
install -d -m 0755 -o root -g root "$app/plugins"
while IFS= read -r -d '' file; do
  if [[ ! $file -ef $app/$file ]]; then
    install -Dm0644 "$file" "$app/$file"
  fi
done < <(find sdk/js sdk/python -type f ! -path '*/__pycache__/*' -print0)
# Remove plugin sources shipped by older versions; keep admin-installed plugins.
rm -rf -- "$app/bundled-plugins"
for file in package.json server/*.js public/index.html public/{assets,js,js/pages}/*.js public/css/*.css; do
  if [[ ! $file -ef $app/$file ]]; then
    install -Dm0644 "$file" "$app/$file"
  fi
done
while IFS= read -r -d '' file; do
  if [[ ! $file -ef $app/$file ]]; then
    install -Dm0644 "$file" "$app/$file"
  fi
done < <(find napuketto/patches napuketto/stub -type f ! -name '*.so' -print0 2>/dev/null || true)
install -m0755 helper/dsbot-panel-helper /usr/local/libexec/dsbot-panel/helper
install -m0755 systemd/napuketto-run /usr/local/lib/napuketto/run
install -m0644 systemd/*.service /etc/systemd/system/
visudo -cf sudoers/dsbot-panel
install -m0440 sudoers/dsbot-panel /etc/sudoers.d/dsbot-panel
visudo -cf /etc/sudoers.d/dsbot-panel
saved_plugin_mirrors=""
if [[ -f /etc/dsbot-panel/panel.env ]]; then saved_plugin_mirrors=$(grep '^DSBOT_PLUGIN_GITHUB_MIRRORS=' /etc/dsbot-panel/panel.env | tail -n 1 || true); fi
printf 'DSBOT_PORT=%s\nDSBOT_BIND=%s\n' "$port" "$bind" > /etc/dsbot-panel/panel.env
if [[ -n $saved_plugin_mirrors ]]; then printf '%s\n' "$saved_plugin_mirrors" >> /etc/dsbot-panel/panel.env; fi
if [[ ! -e $data/admin.json ]]; then
  "$node" --input-type=module -e "
    import { randomBytes } from 'node:crypto'
    import { writeFileSync } from 'node:fs'
    writeFileSync(process.argv[1], randomBytes(18).toString('base64url')+'\n',
      { flag: 'wx', mode: 0o600, flush: true })
  " "$password_file"
  (cd "$app"
   sudo -u dsbot-panel "$node" --input-type=module -e "import {setPassword} from './server/auth.js';import {readFileSync} from 'node:fs';setPassword(readFileSync(0,'utf8').trim(),true)" < "$password_file")
  echo "请读取初始密码并及时修改，文件位于 $password_file"
fi
if [[ -n $(find "$app/plugins" -mindepth 2 -maxdepth 2 -name manifest.json -print -quit 2>/dev/null) ]]; then
  echo "正在检查已安装插件的 Python 依赖……"
  if ! /usr/local/libexec/dsbot-panel/helper plugin-deps-repair; then
    echo "部分插件的 Python 依赖未能安装，请检查上方输出后重试。" >&2
  fi
fi
systemctl daemon-reload
systemctl enable dsbot-panel.service
systemctl restart dsbot-panel.service
if $open_ufw && LC_ALL=C ufw status | grep -q '^Status: active'; then
  ufw allow "$port/tcp"
fi
case "$bind" in
  0.0.0.0) host=127.0.0.1 ;;
  ::) host='[::1]' ;;
  *:*) host="[$bind]" ;;
  *) host=$bind ;;
esac
curl -fsS --noproxy '*' --retry 8 --retry-connrefused --retry-delay 1 "http://$host:$port/api/health"
echo
