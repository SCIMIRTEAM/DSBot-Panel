import threading
from dsbot_plugin import DSBotPlugin

plugin = DSBotPlugin()


@plugin.on("notice.group_increase")
def welcome(event):
    qq, group, user = event["selfId"], event["groupId"], event["userId"]
    plugin.log("info", f"收到入群通知 qq={qq} group={group} user={user}")
    config = plugin.get_config()["config"]
    groups = {g.strip() for g in config["groups"].replace("，", ",").split(",") if g.strip()}
    if groups and str(group) not in groups:
        return
    message = config["template"].replace("{user_id}", str(user)).replace("{group_id}", str(group))

    def send():
        try:
            plugin.send_group_message(qq, group, message)
        except Exception as exc:
            plugin.log("error", exc)

    timer = threading.Timer(config["delaySec"], send)
    timer.daemon = True
    timer.start()


if __name__ == "__main__":
    plugin.run()
