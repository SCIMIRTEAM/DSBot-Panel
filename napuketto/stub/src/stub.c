/*
 * libnapuketto_stub.so - clean, minimal, open-source replacement for the
 * Napuketto Linux x64 stub.
 *
 * It exports exactly three symbols that the official QQ binary
 * (/opt/QQ/qq) also exports.  Nothing else happens here: no constructors,
 * no destructors, no environment reads, no file I/O, no network, and no
 * tampering with QQ protocol / version / device information.
 *
 * Build: make   (gcc -shared -fPIC -O2 -Wall -Wextra -fvisibility=hidden)
 */

#include <stddef.h>

#define STUB_EXPORT __attribute__((visibility("default")))

/*
 * Resolved from the host process at load time (official QQ exports it at
 * 0x2d9a450).  In the official binary qq_magic_napi_register is an alias of
 * this very function (same address, size 93), so a direct forward is the
 * exact equivalent.
 */
extern void napi_module_register(void *mod) STUB_EXPORT;

STUB_EXPORT void qq_magic_napi_register(void *mod)
{
    napi_module_register(mod);
}

/*
 * node::IsEnvironmentStopping(v8::Isolate *)
 *
 * Official QQ (0x2d976b0) sets bl = 1, and at 0x2d976bf-0x2d976c4 tests
 * rdi and jumps straight to the return when the isolate pointer is NULL,
 * i.e. a NULL isolate yields true.  For a non-NULL isolate the real
 * implementation inspects the environment; this stub deliberately does not
 * touch the isolate and reports "not stopping" (false), which is the safe
 * answer for a host that is not shutting down.
 */
STUB_EXPORT int _ZN4node21IsEnvironmentStoppingEPN2v87IsolateE(void *isolate)
{
    return isolate == NULL;
}

/*
 * PerfTrace: official QQ ships a ~20 KB tracing routine (0x2c1bdd0, size
 * 20135) that formats and records performance events.  Tracing is purely
 * diagnostic, so the replacement is an empty no-op.  Arguments are ignored
 * (System V AMD64 ABI: the caller owns argument cleanup).
 */
STUB_EXPORT void PerfTrace(void)
{
}
