"""Start the portable Windows desktop helper."""

import sys

sys.dont_write_bytecode = True

import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .client import Client, Error, poll, show
from .tasks import process_item, run
from .windows import Installation, choose, connect, prepare_desktop


def main():
    if not sys.stdout.isatty():
        sys.stdout.reconfigure(encoding="utf-8")
    root = Path(__file__).resolve().parent.parent
    data = root / "data"
    data.mkdir(exist_ok=True)
    config = json.loads((root / "config.json").read_text(encoding="utf-8-sig"))
    client = Client(config["base_url"])
    installation = Installation(data)
    token = data / "device.dat"
    with ThreadPoolExecutor(
        max_workers=1, initializer=prepare_desktop, initargs=(data,)
    ) as worker:

        def execute(claim, lease, task):
            future = worker.submit(run, data, installation.info, claim, lease, task)
            try:
                return future.result()
            except KeyboardInterrupt:
                lease.ended.set()
                try:
                    future.result()
                except Error:
                    pass
                raise

        def handle(claim):
            return process_item(client, data, claim, execute)

        try:
            show("已连接 " + connect(client, token))
            poll(client, installation.report, handle, lambda: choose(data))
        except Error as exc:
            if exc.code != "DEVICE_REVOKED":
                show("平台请求失败，请检查平台地址并重新启动桌面助手")
                return 1
            token.unlink(missing_ok=True)
            client.token = None
            show("已在网页上断开，请重新配对")
            if sys.stdin.isatty():
                input()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        pass
    except (ValueError, OSError, KeyError, RuntimeError):
        show("启动失败，请检查配置文件和助手文件夹的读写权限")
        sys.exit(1)
