"""Device-only P13 protocol. Browser cookies and redirects are never used."""

import http.client
import json
import platform
import threading
import time
import uuid
from urllib.parse import urlsplit

from .manifest import VERSION

STEPS = {
    "corpus": "准备语料文件",
    "build": "建库与载入",
    "settings": "选工具与设置",
    "run": "运行并核对数字",
    "export": "截图与导出",
    "upload": "上传产物",
}
PAUSES = {
    "AntConc 未找到": "ANTCONC_NOT_FOUND",
    "版本不支持": "ANTCONC_VERSION",
    "AntConc 已在运行": "ANTCONC_RUNNING",
    "等待许可协议": "LICENSE_PENDING",
    "界面与预期不同": "UI_UNEXPECTED",
}
FAILURES = {
    "对话框超时": "DIALOG_TIMEOUT",
    "设置不一致": "SETTINGS_MISMATCH",
    "语料文本不可用": "CORPUS_TEXT_UNAVAILABLE",
    "上传失败": "UPLOAD_FAILED",
}


def show(text):
    print(text, flush=True)


class Error(Exception):
    def __init__(self, code, message=""):
        self.code, self.message = code, message
        super().__init__(code)


def multipart(claim, meta):
    boundary = uuid.uuid4().hex
    chunks = []
    for key, value in (("claim", claim), ("outcome", "succeeded")):
        chunks.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode()
        )
    for key, ext, mime in (
        ("screenshot", ".png", "image/png"),
        ("export", ".txt", "text/plain"),
        ("manifest", ".json", "application/json"),
    ):
        path = meta.with_suffix(ext)
        chunks.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"; filename="{path.name}"\r\nContent-Type: {mime}\r\n\r\n'.encode()
        )
        chunks.extend([path.read_bytes(), b"\r\n"])
    chunks.append(f"--{boundary}--\r\n".encode())
    return b"".join(chunks), "multipart/form-data; boundary=" + boundary


class Client:
    def __init__(self, base_url):
        url = urlsplit(base_url)
        if (
            url.scheme not in ("http", "https")
            or not url.hostname
            or url.username
            or url.path not in ("", "/")
            or url.query
            or url.fragment
        ):
            raise ValueError("平台地址无效")
        self.origin = url.scheme + "://" + url.netloc
        self.connection = (
            http.client.HTTPSConnection
            if url.scheme == "https"
            else http.client.HTTPConnection
        )
        self.host = url.netloc
        self.token = None
        self.version = {"helper_version": VERSION, "windows": platform.version()}

    def request(self, path, body, content_type):
        headers = {"Content-Type": content_type}
        if self.token and path not in ("pair", "token"):
            headers["Authorization"] = "Bearer " + self.token
        conn = self.connection(self.host, timeout=15)
        try:
            conn.request(
                "GET" if body is None else "POST", "/api/helper/" + path, body, headers
            )
            res = conn.getresponse()
            data = res.read()
            if res.status >= 500 or res.status in (408, 429):
                raise OSError("服务暂不可用")
            if res.status == 401:
                raise Error("DEVICE_REVOKED")
            if res.status == 413:
                raise Error("ARTIFACT_TOO_LARGE", "请缩小语料范围后重新运行")
            if res.status >= 300:
                try:
                    err = json.loads(data)["error"]
                except (ValueError, KeyError, TypeError):
                    raise Error("REQUEST_FAILED") from None
                raise Error(err["code"], err["message"])
            if body is None and res.status == 200:
                return data
            return json.loads(data) if data else None
        finally:
            conn.close()

    def call(self, path, params=None, *, meta=None, wait=time.sleep):
        if meta:
            body, mime = multipart(params["claim"], meta)
        else:
            body = json.dumps(params).encode() if params is not None else None
            mime = "application/json"
        attempt = 0
        while True:
            wait(0)
            try:
                return self.request(path, body, mime)
            except (OSError, http.client.HTTPException):
                if meta and attempt == 3:
                    raise Error("UPLOAD_FAILED") from None
                if not attempt:
                    show("暂时无法连接平台，正在重试")
                wait((5, 10, 30)[min(attempt, 2)])
                attempt += 1

    def pair(self, wait=time.sleep):
        while True:
            pair = self.call(
                "pair",
                dict(self.version, device_name=platform.node()[:40] or "Windows"),
            )
            code = pair["pair_code"].replace("-", "")
            show(f"配对码 {code[:4]}-{code[4:]}，10 分钟内在网页上输入")
            while True:
                wait(pair["interval"])
                try:
                    answer = self.call("token", {"device_code": pair["device_code"]})
                except Error as exc:
                    if exc.code == "PAIR_EXPIRED":
                        break
                    raise
                if answer["state"] == "paired":
                    self.token = answer["token"]
                    return answer["user_name"]


class Lease:
    def __init__(self, client, claim):
        self.client = client
        self.path = f"items/{claim['item_id']}/"
        self.number = claim["claim"]
        self.ended = threading.Event()
        self.error = None

    def wait(self, seconds=0):
        if self.ended.wait(seconds):
            raise self.error or Error("CLAIM_STALE")

    def post(self, method, **data):
        return self.client.call(
            self.path + method, {"claim": self.number, **data}, wait=self.wait
        )

    def renew(self):
        try:
            while not self.ended.wait(20):
                if self.post("renew")["stop"]:
                    raise Error("STOP")
        except Error as exc:
            self.error = exc
            self.ended.set()

    def progress(self, step):
        self.post("progress", step=step)
        show(STEPS[step])

    def download(self, role):
        job = self.post("corpus-text", role=role)["job_id"]
        path = f"{self.path}corpus-text/{job}?claim={self.number}"
        while True:
            result = self.client.call(path, wait=self.wait)
            if isinstance(result, bytes):
                return result
            self.wait(1)


def failure(exc):
    if isinstance(exc, Error):
        if exc.code in ("UPLOAD_FAILED", "ARTIFACT_TOO_LARGE"):
            return {
                "outcome": "failed",
                "code": "UPLOAD_FAILED",
                "message": exc.message,
            }
        if exc.code == "CORPUS_TEXT_UNAVAILABLE":
            return {"outcome": "failed", "code": exc.code, "message": exc.message}
    title, _, extra = str(exc).partition("：")
    if title in FAILURES:
        return {"outcome": "failed", "code": FAILURES[title], "message": extra}
    return {
        "outcome": "pause",
        "code": PAUSES.get(title, "UI_UNEXPECTED"),
        "message": extra if title == "版本不支持" else "",
    }


def process(client, claim, execute):
    lease = Lease(client, claim)
    renewal = threading.Thread(target=lease.renew, daemon=True)
    renewal.start()
    try:
        show(f"批次 {claim['batch_id']} · {claim['recipe']['source']['name']}")
        try:
            lease.progress("corpus")
            meta = execute(claim, lease)
            lease.progress("upload")
            return client.call(
                lease.path + "finish",
                {"claim": lease.number},
                meta=meta,
                wait=lease.wait,
            )
        except Exception as exc:  # noqa: BLE001 - UIA and Win32 exceptions must pause the batch
            issue = lease.error or exc
            if isinstance(issue, Error):
                if issue.code == "CLAIM_STALE":
                    return
                if issue.code == "DEVICE_REVOKED":
                    raise issue
            outcome = (
                {"outcome": "cancelled"}
                if isinstance(issue, Error) and issue.code == "STOP"
                else failure(issue)
            )
    finally:
        lease.ended.set()
        renewal.join()
    try:
        return client.call(lease.path + "finish", dict(outcome, claim=lease.number))
    except Error as exc:
        if exc.code != "CLAIM_STALE":
            raise


def poll(client, report, handle, choose, wait=time.sleep):
    previous = None
    while True:
        result = client.call("next", dict(client.version, **report()))
        if result["claim"]:
            previous = None
            item = handle(result["claim"])
            if item and item.get("failure"):
                show(item["failure"]["message"])
            continue
        paused = result.get("paused")
        if paused and previous != paused:
            show(paused["message"] + "。处理后在网页上点继续")
            if paused["code"] in ("ANTCONC_NOT_FOUND", "ANTCONC_VERSION"):
                choose()
        previous = paused
        wait(5)
