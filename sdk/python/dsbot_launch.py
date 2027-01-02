# Start a Python plugin, restoring the standard traceback handler instead of Ubuntu apport.
import os
import runpy
import sys

sys.excepthook = sys.__excepthook__
if len(sys.argv) < 2:
    raise SystemExit('缺少插件入口文件')
entry = os.path.abspath(sys.argv[1])
sys.argv = sys.argv[1:]
sys.path[0] = os.path.dirname(entry)
runpy.run_path(entry, run_name='__main__')
