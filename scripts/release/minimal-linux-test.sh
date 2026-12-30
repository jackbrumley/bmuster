#!/bin/sh
# Inside a minimal Linux container (SPEC-SERVER-INSTALL I23): installs the
# unpacked server bundle at /bundle without a service, starts it and waits for
# /readyz. Uses only what the image has, because that is the point: the
# bundle's own Node makes the request, not curl.
#
#   docker run --rm -v <unpacked bundle>:/bundle:ro \
#     -v ./scripts/release/minimal-linux-test.sh:/test.sh:ro debian:13-slim sh /test.sh
set -eu

if ls /lib/*/libatomic.so.1 /usr/lib/*/libatomic.so.1 /lib64/libatomic.so.1 /usr/lib64/libatomic.so.1 2>/dev/null; then
	echo "this image has its own libatomic, so it proves nothing" >&2
	exit 1
fi

/bundle/bmuster-server install --no-service --prefix /opt/bmuster-server --data-dir /var/lib/bmuster-server
/opt/bmuster-server/current/bmuster-server run --data-dir /var/lib/bmuster-server >/tmp/server.log 2>&1 &

LD_LIBRARY_PATH=/bundle/node/lib NODE_TLS_REJECT_UNAUTHORIZED=0 NODE_NO_WARNINGS=1 /bundle/node/bin/node -e '
const until = Date.now() + 60000;
const ask = () =>
	fetch("https://127.0.0.1:8443/readyz")
		.then((reply) => (reply.ok ? reply.text() : Promise.reject(new Error(String(reply.status)))))
		.then(
			(text) => { console.log(text); process.exit(0); },
			(error) => {
				if (Date.now() > until) { console.error("not ready:", error); process.exit(1); }
				setTimeout(ask, 500);
			}
		);
ask();
' || {
	cat /tmp/server.log >&2
	exit 1
}
