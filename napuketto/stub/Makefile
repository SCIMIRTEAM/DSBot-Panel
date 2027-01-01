# Build the clean, minimal Napuketto Linux x64 stub.
#
#   make        -> ./libnapuketto_stub.so
#   make check  -> verify the exported dynamic symbols
#   make clean

CC      := gcc
CFLAGS  ?= -O2 -Wall -Wextra
CFLAGS  += -fPIC -fvisibility=hidden
LDFLAGS ?= -shared -Wl,--as-needed

TARGET  := libnapuketto_stub.so
SRC     := src/stub.c

EXPECTED := PerfTrace _ZN4node21IsEnvironmentStoppingEPN2v87IsolateE qq_magic_napi_register

.PHONY: all clean check

all: $(TARGET)

$(TARGET): $(SRC)
	$(CC) $(CFLAGS) $(LDFLAGS) -o $@ $<

check: $(TARGET)
	@actual=$$(readelf --dyn-syms -W $(TARGET) \
		| awk '$$5 == "GLOBAL" && $$6 == "DEFAULT" && $$7 != "UND" { print $$8 }' \
		| sed 's/@.*//' | sort); \
	expected=$$(printf '%s\n' $(EXPECTED) | sort); \
	if [ "$$actual" = "$$expected" ]; then \
		echo "OK: $(TARGET) exports exactly the 3 expected symbols:"; \
		echo "$$actual" | sed 's/^/  /'; \
	else \
		echo "FAIL: exported symbols differ from the expected set"; \
		echo "expected:"; echo "$$expected" | sed 's/^/  /'; \
		echo "actual:";   echo "$$actual"   | sed 's/^/  /'; \
		exit 1; \
	fi
	@echo "Undefined imports (resolved from the host process):"
	@readelf --dyn-syms -W $(TARGET) | awk '$$7 == "UND" && $$8 != "" { print "  " $$8 }'

clean:
	rm -f $(TARGET)
