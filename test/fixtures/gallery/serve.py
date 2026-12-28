"""Static file server for the gallery preview: stdlib only, with HTTP byte-range support.

python3 serve.py <port> [directory]

`python3 -m http.server` ignores Range requests, and Chrome then treats every <video> as
unseekable (seekable = 0-0), so chapter seeks can't be tested against it. GitHub Pages
and GitHub release assets do serve ranges; this server mirrors that behaviour.
"""
import os
import re
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

RANGE = re.compile(r"^bytes=(\d*)-(\d*)$")


class RangeHandler(SimpleHTTPRequestHandler):
    def send_head(self):
        match = RANGE.match(self.headers.get("Range", "").strip())
        if not match:
            self._accept_ranges = True  # advertise ranges on ordinary responses
            return super().send_head()
        path = self.translate_path(self.path)
        if os.path.isdir(path):
            self.send_error(416)
            return None
        try:
            handle = open(path, "rb")
        except OSError:
            self.send_error(404, "File not found")
            return None
        size = os.fstat(handle.fileno()).st_size
        start = int(match.group(1) or 0)
        end = min(int(match.group(2)) if match.group(2) else size - 1, size - 1)
        if start > end or start >= size:
            handle.close()
            self.send_error(416, "Requested range not satisfiable")
            return None
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Last-Modified", self.date_time_string(int(os.fstat(handle.fileno()).st_mtime)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        handle.seek(start)
        self._remaining = end - start + 1
        return handle

    def copyfile(self, source, outputfile):
        remaining = getattr(self, "_remaining", None)
        if remaining is None:
            return super().copyfile(source, outputfile)
        self._remaining = None
        while remaining > 0:
            chunk = source.read(min(65536, remaining))
            if not chunk:
                break
            outputfile.write(chunk)
            remaining -= len(chunk)

    def end_headers(self):
        if getattr(self, "_accept_ranges", False):
            self._accept_ranges = False
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):  # one compact line per request
        if self.command != "GET" or "favicon" in fmt % args:
            return
        super().log_message(fmt, *args)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    if len(sys.argv) > 2:
        os.chdir(sys.argv[2])
    ThreadingHTTPServer(("127.0.0.1", port), RangeHandler).serve_forever()
