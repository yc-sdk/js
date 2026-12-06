# Test TLS certificates

Test-only PKI for the fake gRPC server in `src/testing/`: a CA (`ca.crt`), a server certificate for
`localhost` and `127.0.0.1`, and a client certificate for mTLS. Valid for 100 years. The CA key is
deleted after signing. Never use these files outside tests.

To regenerate, run from this directory (OpenSSL 3 or later):

```sh
openssl req -x509 -newkey rsa:2048 -nodes -days 36500 -subj '/CN=yc-sdk test CA' -keyout ca.key -out ca.crt
openssl req -newkey rsa:2048 -nodes -subj '/CN=localhost' -keyout server.key -out server.csr
printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\n' > server.ext
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 36500 -extfile server.ext -out server.crt
openssl req -newkey rsa:2048 -nodes -subj '/CN=yc-sdk test client' -keyout client.key -out client.csr
openssl x509 -req -in client.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 36500 -out client.crt
rm ca.key ca.srl server.csr server.ext client.csr
```
