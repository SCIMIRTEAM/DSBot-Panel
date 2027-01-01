import os
import sqlite3
import time
from datetime import date, datetime, timedelta

from dsbot_plugin import DSBotPlugin

plugin = DSBotPlugin()
db = sqlite3.connect(os.path.join(plugin.state_dir, "stats.db"))
db.execute("""CREATE TABLE IF NOT EXISTS messages (
    qq TEXT, group_id TEXT, user_id TEXT, day TEXT, count INTEGER,
    PRIMARY KEY(day, qq, group_id, user_id))""")
retention = None
cutoff = None


@plugin.on_config_change
def configure(config):
    global retention
    retention = config["retentionDays"]
    prune()


def prune():
    global cutoff, retention
    if retention is None:
        retention = plugin.get_config()["config"]["retentionDays"]
    oldest = (date.today() - timedelta(days=retention - 1)).isoformat()
    if oldest != cutoff:
        with db:
            db.execute("DELETE FROM messages WHERE day < ?", (oldest,))
        cutoff = oldest


@plugin.on("message.group")
def record(event):
    qq, group = event["selfId"], event["groupId"]
    plugin.log("info", f"收到群消息 qq={qq} group={group} len={len(event.get('text', ''))}")
    prune()
    day = datetime.fromtimestamp(event.get("time", time.time())).date().isoformat()
    if day >= cutoff:
        with db:
            db.execute("""INSERT INTO messages VALUES (?, ?, ?, ?, 1)
                ON CONFLICT DO UPDATE SET count = count + 1""",
                       (qq, group, event["userId"], day))


def overview(account, days, deadline):
    qq = account["qq"]
    args = (qq, days[0].isoformat(), days[-1].isoformat())
    scope = " FROM messages WHERE qq = ? AND day BETWEEN ? AND ? "
    counts = dict(db.execute("SELECT day, SUM(count)" + scope + "GROUP BY day", args))
    groups, speakers = db.execute(
        "SELECT COUNT(DISTINCT group_id), COUNT(DISTINCT user_id)" + scope, args
    ).fetchone()
    top = db.execute("SELECT group_id, SUM(count) AS n" + scope +
                     "GROUP BY group_id ORDER BY n DESC, group_id LIMIT 10", args).fetchall()
    names = {}
    remaining = deadline - time.monotonic()
    if top and remaining > 0:
        try:
            items = plugin.get_group_list(qq, timeout=remaining)
            names = {str(g["group_id"]): g.get("group_name") for g in items}
        except Exception as exc:
            plugin.log("warn", f"无法读取群名 qq={qq} {exc}")
    return dict(**account, total=sum(counts.values()), activeGroups=groups, speakers=speakers,
                daily=[dict(label=f"{d.month}/{d.day}", count=counts.get(d.isoformat(), 0))
                       for d in days],
                topGroups=[dict(groupId=g, name=names.get(g) or f"群 {g}", count=n)
                           for g, n in top])


@plugin.on_page_query
def query(action, params):
    if action != "overview":
        raise ValueError("未知操作")
    deadline = time.monotonic() + 3
    prune()
    today = date.today()
    days = [today - timedelta(days=i) for i in range(6, -1, -1)]
    return {"accounts": [overview(a, days, deadline) for a in plugin.get_accounts()]}


if __name__ == "__main__":
    plugin.run()
