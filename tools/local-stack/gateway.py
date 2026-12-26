"""Local stand-in for the Supabase API gateway plus a mail catcher. Development only, standard library only.

/auth/v1/*      -> Supabase Auth on 127.0.0.1:9999
/realtime/v1/*  -> Supabase Realtime on 127.0.0.1:54326, WebSockets included
/storage/v1/*   -> Supabase Storage on 127.0.0.1:54327
/mail       -> JSON list of the emails Auth has sent (SMTP on 127.0.0.1:54325) and the server's receipts
/emails     -> plays the mail company for the server; the first message to an address starting with "mailfail" is refused
"""
import base64, http.client, json, os, pathlib, re, secrets, shlex, socket, socketserver, subprocess, sys, threading, time
from email import message_from_bytes, policy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOME = pathlib.Path(os.environ.get("MOTORESQ_DEV", pathlib.Path.home() / ".motoresq-dev"))
STATE = HOME / "keys.json"
PORT, AUTH_PORT, DATABASE = int(os.environ.get("GATEWAY_PORT", 54321)), int(os.environ.get("AUTH_PORT", 9999)), os.environ.get("LOCAL_DATABASE", "postgres")
DEMO = DATABASE != "postgres"  # the second project, for the public demo: Auth only
PUBLIC = f"http://127.0.0.1:{PORT}"
MAILS = []


def b64(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def state():
    """Per-machine signing key and API secret, generated on first use and never committed."""
    if STATE.exists():
        return json.loads(STATE.read_text())
    der = subprocess.run("openssl ecparam -name prime256v1 -genkey -noout | openssl ec -text -noout 2>/dev/null",
                         shell=True, check=True, capture_output=True, text=True).stdout
    grab = lambda a, b: bytes.fromhex(re.sub(r"[^0-9a-f]", "", der.split(a)[1].split(b)[0]))
    d, pub = grab("priv:", "pub:")[-32:].rjust(32, b"\0"), grab("pub:", "ASN1")[-64:]
    s = {"hs": secrets.token_hex(32), "secret_key": "sb_secret_local_" + secrets.token_hex(16),
         "jwk": {"kty": "EC", "crv": "P-256", "alg": "ES256", "use": "sig", "kid": secrets.token_hex(8), "key_ops": ["sign", "verify"],
                 "d": b64(d), "x": b64(pub[:32]), "y": b64(pub[32:])}}
    STATE.write_text(json.dumps(s))
    STATE.chmod(0o600)
    return s


def api_jwt(s, role="service_role"):
    import hashlib, hmac
    now = int(time.time())
    body = ".".join(b64(json.dumps(x).encode()) for x in (
        {"alg": "HS256", "typ": "JWT", "kid": "local-secret"}, {"role": role, "iss": "local", "iat": now, "exp": now + 86400}))
    return body + "." + b64(hmac.new(s["hs"].encode(), body.encode(), hashlib.sha256).digest())


def write_env(folder, s):
    # Verify-only, so the gateway can vouch for the secret API key. Auth never publishes or signs with it.
    shared = {"kty": "oct", "k": b64(s["hs"].encode()), "alg": "HS256", "kid": "local-secret", "key_ops": ["verify"]}
    env = {
        "GOTRUE_API_HOST": "127.0.0.1", "PORT": str(AUTH_PORT), "GOTRUE_DB_DRIVER": "postgres", "GOTRUE_DB_NAMESPACE": "auth",
        "DATABASE_URL": f"postgres://supabase_auth_admin:postgres@127.0.0.1:54322/{DATABASE}?sslmode=disable",
        "API_EXTERNAL_URL": PUBLIC + "/auth/v1", "GOTRUE_SITE_URL": "http://localhost:3000",
        "GOTRUE_URI_ALLOW_LIST": "http://localhost:3000/**,http://127.0.0.1:3000/**",
        "GOTRUE_JWT_SECRET": s["hs"], "GOTRUE_JWT_KEYS": json.dumps([s["jwk"], shared]), "GOTRUE_JWT_AUD": "authenticated",
        "GOTRUE_JWT_DEFAULT_GROUP_NAME": "authenticated", "GOTRUE_JWT_ADMIN_ROLES": "service_role",
        "GOTRUE_JWT_ISSUER": PUBLIC + "/auth/v1", "GOTRUE_JWT_EXP": "3600", "GOTRUE_JWT_VALIDMETHODS": "HS256,ES256",
        "GOTRUE_EXTERNAL_EMAIL_ENABLED": "true", "GOTRUE_EXTERNAL_PHONE_ENABLED": "false", "GOTRUE_EXTERNAL_ANONYMOUS_USERS_ENABLED": "true", "GOTRUE_RATE_LIMIT_ANONYMOUS_USERS": "10000", "GOTRUE_MAILER_AUTOCONFIRM": "false",
        "GOTRUE_PASSWORD_MIN_LENGTH": "10", "GOTRUE_SMTP_HOST": "127.0.0.1", "GOTRUE_SMTP_PORT": "54325",
        "GOTRUE_SMTP_ADMIN_EMAIL": "noreply@motoresq.test", "GOTRUE_SMTP_SENDER_NAME": "MotoResQ",
        "GOTRUE_SMTP_MAX_FREQUENCY": "1s", "GOTRUE_RATE_LIMIT_EMAIL_SENT": "10000", "GOTRUE_LOG_LEVEL": "warn",
        "GOTRUE_MAILER_URLPATHS_CONFIRMATION": "/auth/v1/verify", "GOTRUE_MAILER_URLPATHS_RECOVERY": "/auth/v1/verify",
        "GOTRUE_MAILER_EXTERNAL_HOSTS": "127.0.0.1",
    }
    # What the other services check tokens with: the public half of the signing key, and the shared secret behind the API keys.
    public = {k: v for k, v in s["jwk"].items() if k not in ("d", "key_ops")}
    jwks = json.dumps({"keys": [public, shared]})
    realtime = {
        "PORT": "54326", "DB_HOST": "127.0.0.1", "DB_PORT": "54322", "DB_USER": "supabase_admin", "DB_PASSWORD": "postgres", "DB_NAME": "postgres",
        "DB_AFTER_CONNECT_QUERY": "SET search_path TO _realtime", "DB_ENC_KEY": "supabaserealtime", "API_JWT_SECRET": s["hs"], "API_JWT_JWKS": jwks,
        "METRICS_JWT_SECRET": s["hs"], "SECRET_KEY_BASE": s["hs"], "RELEASE_COOKIE": s["hs"][:32], "ERL_AFLAGS": "-proto_dist inet_tcp", "ECTO_IPV6": "false",
        "GEN_RPC_SOCKET_IP": "127.0.0.1", "CLUSTER_STRATEGIES": "", "RLIMIT_NOFILE": "10000", "APP_NAME": "realtime", "SEED_SELF_HOST": "true", "RUN_JANITOR": "true",
        "DISABLE_HEALTHCHECK_LOGGING": "true", "SLOT_NAME_SUFFIX": "", "LANG": "en_US.UTF-8", "LC_ALL": "en_US.UTF-8", "MIX_ENV": "prod",
    }
    storage = {
        "SERVER_HOST": "127.0.0.1", "SERVER_PORT": "54327", "SERVER_ADMIN_PORT": "54328", "ANON_KEY": api_jwt(s, "anon"), "SERVICE_KEY": api_jwt(s), "AUTH_JWT_SECRET": s["hs"], "JWT_JWKS": jwks,
        "DATABASE_URL": "postgres://supabase_storage_admin:postgres@127.0.0.1:54322/postgres", "STORAGE_PUBLIC_URL": PUBLIC, "STORAGE_BACKEND": "file",
        "FILE_STORAGE_BACKEND_PATH": "/var/lib/storage", "GLOBAL_S3_BUCKET": "local", "TENANT_ID": "local", "REGION": "local", "FILE_SIZE_LIMIT": "52428800",
        "UPLOAD_SIGNED_URL_EXPIRATION_TIME": "7200", "REQUEST_ALLOW_X_FORWARDED_PATH": "true", "ENABLE_IMAGE_TRANSFORMATION": "false", "NODE_ENV": "production", "LOG_LEVEL": "warn",
    }
    for name, values in (("auth", env),) if DEMO else (("auth", env), ("realtime", realtime), ("storage", storage)):
        path = pathlib.Path(folder) / f"{name}.env"
        path.write_text("".join(f"{k}={shlex.quote(v)}\n" for k, v in values.items()))
        path.chmod(0o600)
    (pathlib.Path(folder) / "anon.jwt").write_text(api_jwt(s, "anon"))


class Smtp(socketserver.StreamRequestHandler):
    def handle(self):
        say = lambda t: self.wfile.write(t.encode() + b"\r\n")
        say("220 local")
        to = []
        while line := self.rfile.readline():
            cmd = line.strip().decode(errors="replace").upper()
            if cmd.startswith("RCPT"):
                to.append(re.search(r"<(.+?)>", line.decode())[1].lower())
            if cmd == "DATA":
                say("354 go")
                raw = b""
                while (part := self.rfile.readline()) not in (b".\r\n", b""):
                    raw += part[1:] if part.startswith(b"..") else part
                m = message_from_bytes(raw, policy=policy.default)
                MAILS.append({"to": to, "subject": m["subject"], "body": m.get_body(("html", "plain")).get_content()})
                del MAILS[:-500]
                to = []
            elif cmd == "QUIT":
                return say("221 bye")
            say("250 ok")


class Gateway(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    keys = None

    def log_message(self, *_):
        pass

    def reply(self, code, body, headers=()):
        self.send_response(code)
        for k, v in headers:
            self.send_header(k, v)
        # Like the hosted gateway, answer for CORS here instead of passing on what Auth says.
        self.send_header("Access-Control-Allow-Origin", self.headers.get("Origin", "*"))
        self.send_header("Access-Control-Allow-Headers", self.headers.get("Access-Control-Request-Headers", "*"))
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def tunnel(self):
        """Hands a WebSocket over to Realtime. It wants a JWT where hosted projects accept the publishable key."""
        path = re.sub(r"apikey=[^&]*", "apikey=" + api_jwt(self.keys, "anon"), self.path[len("/realtime/v1"):]).replace("/websocket", "/socket/websocket", 1)
        try:
            up = socket.create_connection(("127.0.0.1", 54326), timeout=10)
        except OSError:
            return self.reply(502, b'{"message":"Realtime is not running"}')
        up.settimeout(None)
        head = [f"GET {path} HTTP/1.1", "Host: realtime-dev.localhost"] + [f"{k}: {v}" for k, v in self.headers.items() if k.lower() != "host"]
        up.sendall(("\r\n".join(head) + "\r\n\r\n").encode())

        def pump(a, b):
            try:
                while data := a.recv(65536):
                    b.sendall(data)
            except OSError:
                pass
            for x in (a, b):
                try:
                    x.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
        t = threading.Thread(target=pump, args=(up, self.connection), daemon=True)
        t.start()
        pump(self.connection, up)
        t.join()
        self.close_connection = True

    def route(self):
        if self.headers.get("Upgrade", "").lower() == "websocket" and self.path.startswith("/realtime/v1/"):
            return self.tunnel()
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if self.command == "OPTIONS":
            return self.reply(200, b"")
        if self.path.split("?")[0] == "/mail":
            return self.reply(200, json.dumps(MAILS).encode(), [("Content-Type", "application/json")])
        if self.path == "/emails" and self.command == "POST":
            m = json.loads(body)
            fail = m["to"][0].startswith("mailfail") and not any(x["to"] == m["to"] and x.get("key") for x in MAILS)
            MAILS.append({"to": m["to"], "subject": m["subject"], "body": m["html"], "text": m["text"], "key": self.headers.get("Idempotency-Key")})
            del MAILS[:-500]
            return self.reply(500 if fail else 200, b'{"id":"local"}', [("Content-Type", "application/json")])
        prefix, port = next(((p, n) for p, n in (("/auth/v1", AUTH_PORT), ("/realtime/v1", 54326), ("/storage/v1", 54327)) if self.path.startswith(p + "/")), ("", 0))
        if not prefix:
            return self.reply(404, b'{"message":"The light local stack has Auth, Realtime and Storage only"}', [("Content-Type", "application/json")])
        skip = {"host", "connection", "content-length", "accept-encoding"}
        headers = {k: v for k, v in self.headers.items() if k.lower() not in skip}
        if secrets.compare_digest(self.headers.get("apikey", ""), self.keys["secret_key"]):
            headers["Authorization"] = "Bearer " + api_jwt(self.keys)
        if prefix != "/auth/v1":
            headers = {k: v for k, v in headers.items() if k.lower() != "apikey"}
        if prefix == "/realtime/v1":
            headers["Host"] = "realtime-dev.localhost"  # Realtime reads the project from the host name
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
        try:
            c.request(self.command, self.path[len(prefix):], body, headers)
            r = c.getresponse()
            data = r.read()
        except OSError:
            return self.reply(502, json.dumps({"message": prefix + " is not running"}).encode())
        self.reply(r.status, data, [(k, v) for k, v in r.getheaders() if k.lower() not in ("content-length", "connection", "transfer-encoding", "date")
                              and not k.lower().startswith("access-control-")])

    do_GET = do_POST = do_PUT = do_DELETE = do_OPTIONS = do_PATCH = route


if __name__ == "__main__":
    s = state()
    if len(sys.argv) == 3 and sys.argv[1] == "--write-env":
        write_env(sys.argv[2], s)
        sys.exit()
    Gateway.keys = s
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    if not DEMO:
        threading.Thread(target=socketserver.ThreadingTCPServer(("127.0.0.1", 54325), Smtp).serve_forever, daemon=True).start()
    print(f"Local stack ready: {PUBLIC}\nSUPABASE_SECRET_KEY={s['secret_key']}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Gateway).serve_forever()
