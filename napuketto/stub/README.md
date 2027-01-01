# libnapuketto_stub.so —— Napuketto Linux x64 stub 的干净开源替代

本目录提供一个极简、可审计的开源实现，用来替代 Napuketto 随包分发的闭源
`native/prebuilt/linux-x64/libnapuketto_stub.so`。它只导出官方 QQ（`/opt/QQ/qq`）
同样导出的 3 个符号，其余什么都不做。

## 1. 三个导出函数

| 符号 | 本实现的行为 | 依据 |
|---|---|---|
| `qq_magic_napi_register(void *mod)` | 直接转发给宿主进程提供的 `napi_module_register(mod)` | 官方 QQ 中 `napi_module_register` 与 `qq_magic_napi_register` 是同一个地址 `0x2d9a450`（size 93）的别名；参考 stub 也是 `endbr64; jmp napi_module_register@plt` 尾调用 |
| `_ZN4node21IsEnvironmentStoppingEPN2v87IsolateE(void *isolate)` | `isolate != NULL` 返回 0（false）；`isolate == NULL` 返回 1（true） | 官方 QQ `0x2d976b0`：`mov bl,1` 后在 `0x2d976bf`–`0x2d976c4` 对 `rdi` 做 `test`/条件跳转，isolate 为 NULL 时直接返回 true；非 NULL 时才去读环境。本 stub 不触碰 isolate，非 NULL 一律回答“未停止” |
| `PerfTrace(...)` | 空函数（no-op），返回 void | 官方 QQ `0x2c1bdd0`（size 20135）是纯诊断性的性能打点；参考 stub 同样只有 `endbr64; ret` |

实现见 `src/stub.c`：纯 C，用 gcc 编译，符号名直接写作 C 标识符（无需 C++ mangling）。
编译时使用 `-fvisibility=hidden`，仅这 3 个函数标注 `__attribute__((visibility("default")))`。

与参考 stub 的一处有意差异：参考 stub 的 `IsEnvironmentStopping` 是 `endbr64; xor eax,eax; ret`，
即无论 isolate 是否为 NULL 都返回 false。本实现按要求与官方 QQ 的 NULL 检查保持一致
（NULL → true），因为官方 QQ 在该分支上确实返回 true。

## 2. 参考闭源 stub 的安全审计摘要

审计对象：`ref/node_modules/@napuketto/loader/native/prebuilt/linux-x64/libnapuketto_stub.so`
（原始分析见 `analysis/ref_stub_dump.txt`）。

- 体积很小，`.text` 中除 3 个导出函数外只有编译器自带的 `crtstuff` 样板
  （`register_tm_clones` / `deregister_tm_clones` / `__do_global_dtors_aux` / `frame_dummy`），
  由 `stub-linux.cc` 经 GCC 13.3.0（Ubuntu 24.04）编译。
- 动态段中没有 `NEEDED` 条目，也没有 `SONAME`；唯一的非弱未定义符号是 `napi_module_register`，
  其余 `__cxa_finalize`、`_ITM_*`、`__gmon_start__` 均为 glibc 的弱引用。
- `.init_array` / `.fini_array` 各只有 1 项（`frame_dummy` 与 `__do_global_dtors_aux`），
  即没有自定义构造函数或析构函数，dlopen 时不会执行额外代码。
- 字符串表中只有符号名、节名和编译器注释，没有 URL、文件路径、环境变量名或 IP；
  没有网络、文件 I/O、注册表/配置读取相关代码。
- 未发现读取环境变量、收集设备信息或修改 QQ 协议 / 版本号的行为。

结论：参考 stub 本身未见恶意行为，但它闭源、无法从源码复核，且随版本更新可能变化；
本目录的实现把行为收敛到可读的几行 C 代码，便于自行构建与审计。

## 3. 构建

```bash
cd napuketto/stub
make          # 生成 napuketto/stub/libnapuketto_stub.so
make check    # 用 readelf --dyn-syms 校验只导出预期的 3 个符号
make clean
```

实际编译命令：`gcc -O2 -Wall -Wextra -fPIC -fvisibility=hidden -shared -Wl,--as-needed -o libnapuketto_stub.so src/stub.c`

## 4. 在 Napuketto 中使用

```bash
export NAPUKETTO_LINUX_STUB=napuketto/stub/libnapuketto_stub.so
```

把该环境变量指向本库后启动 Napuketto 即可。`qq_magic_napi_register` 依赖宿主进程
（官方 QQ）导出 `napi_module_register`，这与参考 stub 的依赖完全一致。

## 5. 验证结果

`make` 与 `make check` 均已在本环境运行通过：只导出 `PerfTrace`、`_ZN4node21IsEnvironmentStoppingEPN2v87IsolateE`、`qq_magic_napi_register` 三个符号。

本 stub 不包含构造函数 / 析构函数，不读环境变量，不做文件 I/O 或网络访问，也不修改 QQ 的协议、版本或设备信息。
