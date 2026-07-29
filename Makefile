UUID := stickynotes@johnsilver.local
ZIP := build/$(UUID).shell-extension.zip

.PHONY: all check clean install pack

all: check pack

check:
	gjs -m tests/store.test.js
	$(MAKE) pack
	unzip -t $(ZIP)

pack:
	mkdir -p build
	gnome-extensions pack --force --out-dir=build \
		--extra-source=noteStore.js \
		--extra-source=textUtils.js .

install: pack
	gnome-extensions install --force $(ZIP)

clean:
	rm -f $(ZIP)
