#!/usr/bin/env python3
"""SSH ProxyCommand: relay through the egress HTTP proxy from the environment.

Usage: proxy-connect.py <host> <port>
Reads HTTPS_PROXY/https_proxy from the environment; never prints or stores it.
Handles partial writes (large git pushes) with buffered select loop.
"""
import base64
import os
import select
import socket
import sys
from urllib.parse import unquote, urlparse


def main() -> int:
    host, port = sys.argv[1], int(sys.argv[2])
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy") or ""
    if not proxy:
        sock = socket.create_connection((host, port), timeout=20)
        rest = b""
    else:
        u = urlparse(proxy)
        sock = socket.create_connection((u.hostname, u.port or 8080), timeout=20)
        req = f"CONNECT {host}:{port} HTTP/1.1\r\nHost: {host}:{port}\r\n"
        if u.username:
            cred = f"{unquote(u.username)}:{unquote(u.password or '')}"
            req += "Proxy-Authorization: Basic " + base64.b64encode(cred.encode()).decode() + "\r\n"
        req += "\r\n"
        sock.sendall(req.encode())
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = sock.recv(4096)
            if not chunk:
                return 1
            buf += chunk
        if b" 200" not in buf.split(b"\r\n", 1)[0]:
            return 1
        rest = buf.split(b"\r\n\r\n", 1)[1]

    sock.setblocking(False)
    stdin_fd = sys.stdin.buffer.fileno()
    os.set_blocking(stdin_fd, False)
    to_sock = bytearray()
    to_stdout = bytearray(rest)
    stdin_open = True
    sock_open = True
    while sock_open or to_stdout:
        readers = []
        if stdin_open and len(to_sock) < 1 << 20:
            readers.append(stdin_fd)
        if sock_open:
            readers.append(sock)
        writers = []
        if to_sock:
            writers.append(sock)
        if to_stdout:
            writers.append(1)
        if not readers and not writers:
            break
        r, w, _ = select.select(readers, writers, [], 60)
        for src in r:
            if src is sock:
                try:
                    data = sock.recv(65536)
                except BlockingIOError:
                    continue
                if not data:
                    sock_open = False
                else:
                    to_stdout += data
            else:
                try:
                    data = os.read(stdin_fd, 65536)
                except BlockingIOError:
                    continue
                if not data:
                    stdin_open = False
                    if not to_sock:
                        try:
                            sock.shutdown(socket.SHUT_WR)
                        except OSError:
                            pass
                else:
                    to_sock += data
        for dst in w:
            if dst is sock and to_sock:
                try:
                    n = sock.send(to_sock)
                    del to_sock[:n]
                    if not to_sock and not stdin_open:
                        try:
                            sock.shutdown(socket.SHUT_WR)
                        except OSError:
                            pass
                except BlockingIOError:
                    pass
            elif dst == 1 and to_stdout:
                try:
                    n = os.write(1, to_stdout)
                    del to_stdout[:n]
                except BlockingIOError:
                    pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
