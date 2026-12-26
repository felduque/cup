# HTTP and API transport

The caller must recheck store ownership immediately before providing the
origin and resolve any credential by workspace, destination and ID. The
engine does not query the database. It accepts a validated task, a fixed
origin, cancellation signal and absolute deadline.

Only HTTPS on the default port is allowed outside the gated test fixture.
Every redirect must stay on the same origin. Pinned requests use public
addresses, no cookie jar, no connection pool and standard TLS verification.
Credentials are never forwarded over plaintext. Only GET and HEAD are
supported. The transport requests identity encoding and rejects encoded
bodies instead of expanding them. Responses are buffered up to 1 MiB per
hop with a 16 KiB header limit and at most five redirects.

Per-hop timings distinguish DNS (not available for literal IPs), socket
connection, TLS when observed, time to response headers and download.
Headers are not an exact first-byte measurement. Byte counts cover response
bodies, not wire overhead. A redirect count measures followed hops.
Only normalized failure labels, numeric measurements and reuse flags leave
the engine. No response body is returned.
