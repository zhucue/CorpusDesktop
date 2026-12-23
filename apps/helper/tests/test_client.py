import io
import unittest
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from corpus_helper.client import Client, Error, Lease, failure, poll, process
from corpus_helper.tasks import cached, process_item

CLAIM = {
    "item_id": "item",
    "claim": 3,
    "batch_id": "batch",
    "recipe": {"source": {"name": "Word"}},
}


class Loop(unittest.TestCase):
    def setUp(self):
        self.client = Client("http://localhost:1234")
        self.waits = []
        self.client.request = Mock()
        self.show = self.enterContext(patch("corpus_helper.client.show"))
        root = Path(__file__).resolve().parents[3] / "tmp/p13-3/h3"
        root.mkdir(parents=True, exist_ok=True)
        self.root = Path(self.enterContext(TemporaryDirectory(dir=root)))

    def test_pair_restarts_after_expiration(self):
        pending = {"device_code": "private", "pair_code": "ABCD1234", "interval": 3}
        self.client.request.side_effect = [
            pending,
            Error("PAIR_EXPIRED"),
            pending,
            {"state": "pending"},
            {"state": "paired", "token": "device-token", "user_name": "用户"},
        ]
        self.assertEqual(self.client.pair(self.waits.append), "用户")
        self.assertEqual(self.client.token, "device-token")
        self.assertEqual(self.waits, [3, 3, 3])
        self.assertNotIn("private", str(self.show.call_args_list))
        self.assertNotIn("device-token", str(self.show.call_args_list))

    def test_device_request_uses_only_its_own_credentials(self):
        client = Client("http://localhost:1234")
        client.token = "device-token"
        client.connection = Mock()
        connection = client.connection.return_value
        response = connection.getresponse.return_value
        response.status = 200
        response.read.return_value = b"{}"
        for path in ("pair", "token", "next"):
            client.call(path, {})
            method, target, _, headers = connection.request.call_args.args
            self.assertEqual((method, target), ("POST", "/api/helper/" + path))
            self.assertNotIn("Cookie", headers)
            self.assertEqual(
                headers.get("Authorization"),
                "Bearer device-token" if path == "next" else None,
            )
        response.read.return_value = b"PK"
        self.assertEqual(client.call("items/id/corpus-text/job?claim=1"), b"PK")
        self.assertEqual(connection.request.call_args.args[0], "GET")
        for status, code in (
            (413, "ARTIFACT_TOO_LARGE"),
            (401, "DEVICE_REVOKED"),
            (409, "CLAIM_STALE"),
        ):
            response.status = status
            response.read.return_value = (
                b'{"error":{"code":"CLAIM_STALE","message":"expired"}}'
            )
            with self.assertRaisesRegex(Error, code):
                client.call("items/id/renew", {"claim": 1})
        self.assertEqual(connection.close.call_count, 7)

    def test_backoff_continues_at_thirty_seconds(self):
        self.client.request.side_effect = [OSError()] * 5 + [{"claim": None}]
        self.assertEqual(
            self.client.call("next", {}, wait=self.waits.append), {"claim": None}
        )
        self.assertEqual(list(filter(None, self.waits)), [5, 10, 30, 30, 30])

    def test_upload_reuses_identical_bytes_and_stops_on_limit(self):
        meta = self.root / "Word.json"
        for ext in (".json", ".png", ".txt"):
            meta.with_suffix(ext).write_bytes(ext.encode())
        for issue, code, count in (
            (OSError(), "UPLOAD_FAILED", 4),
            (Error("ARTIFACT_TOO_LARGE"), "ARTIFACT_TOO_LARGE", 1),
        ):
            self.client.request.reset_mock()
            self.client.request.side_effect = issue
            with self.assertRaisesRegex(Error, code):
                self.client.call(
                    "finish", {"claim": 3}, meta=meta, wait=self.waits.append
                )
            calls = self.client.request.call_args_list
            self.assertEqual(len(calls), count)
            self.assertEqual(calls[0], calls[-1])
            for part in ("claim", "outcome", "screenshot", "export", "manifest"):
                self.assertIn(f'name="{part}"'.encode(), calls[0].args[1])
        self.assertEqual(list(filter(None, self.waits)), [5, 10, 30])

    def test_poll_paused_and_resume(self):
        pause = {
            "claim": None,
            "paused": {"code": "ANTCONC_NOT_FOUND", "message": "未找到"},
        }
        self.client.call = Mock(
            side_effect=[pause, pause, {"claim": CLAIM}, Error("DEVICE_REVOKED")]
        )
        picker = Mock()
        work = Mock(return_value=None)
        with self.assertRaisesRegex(Error, "DEVICE_REVOKED"):
            poll(self.client, dict, work, picker, self.waits.append)
        self.assertEqual(self.waits, [5, 5])
        picker.assert_called_once()
        work.assert_called_once()

    def test_stop_stale_revoked(self):
        # Simulate a lease notification during UIA execution.
        for code in ("STOP", "CLAIM_STALE", "DEVICE_REVOKED"):
            self.client.call = Mock(return_value={})

            def execute(claim, lease, code=code):
                lease.error = Error(code)
                lease.ended.set()
                lease.wait(30)
                self.fail("continued after interruption")

            if code == "DEVICE_REVOKED":
                with self.assertRaisesRegex(Error, code):
                    process(self.client, CLAIM, execute)
            else:
                process(self.client, CLAIM, execute)
            if code == "STOP":
                self.client.call.assert_called_with(
                    "items/item/finish", {"outcome": "cancelled", "claim": 3}
                )
            else:
                self.assertEqual(self.client.call.call_count, 1)

    def test_keep_only_successful_attempt(self):
        claim = dict(CLAIM, item_id="b36df206-659c-4bf8-9ccc-04d606553ee4")
        folder = self.root / "tasks" / claim["item_id"]

        def run(current, lease, work):
            (work / "builder").mkdir()
            for suffix in (".png", ".txt", ".json", "-stoplist.txt"):
                (work / ("Word" + suffix)).write_bytes(b"sample")
            return work / "Word.json"

        for state in ("cancelled", "failed", "succeeded"):
            self.client.call = Mock(side_effect=[None, None, {"state": state}])
            result = process_item(self.client, self.root, claim, run)
            self.assertEqual(result["state"], state)
            expected = (
                {"Word.png", "Word.txt", "Word.json"} if state == "succeeded" else set()
            )
            self.assertEqual({p.name for p in folder.iterdir()}, expected)
        self.client.call = Mock(side_effect=[None, Error("CLAIM_STALE")])
        self.assertIsNone(process_item(self.client, self.root, claim, run))
        self.assertEqual({p.name for p in folder.iterdir()}, expected)

    def test_renew_stop(self):
        lease = Lease(self.client, CLAIM)
        lease.ended = Mock()
        lease.ended.wait.return_value = False
        self.client.request.return_value = {"stop": True}
        lease.renew()
        self.assertEqual(lease.error.code, "STOP")
        self.assertEqual(lease.ended.wait.call_args_list[0].args, (20,))
        lease.ended.set.assert_called_once()

    def test_error_outcome(self):
        for msg, code, outcome in (
            ("版本不支持：4.5", "ANTCONC_VERSION", "pause"),
            ("等待许可协议", "LICENSE_PENDING", "pause"),
            ("设置不一致：Case", "SETTINGS_MISMATCH", "failed"),
            ("对话框超时", "DIALOG_TIMEOUT", "failed"),
        ):
            result = failure(RuntimeError(msg))
            self.assertEqual((result["code"], result["outcome"]), (code, outcome))
        self.assertEqual(failure(Error("ARTIFACT_TOO_LARGE"))["code"], "UPLOAD_FAILED")

    def test_download_pending_cached_and_invalid(self):
        lease = Lease(self.client, CLAIM)
        version = "0123456789abcdef"
        corpus = {"role": "target", "files": 1}

        def archive(name):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as z:
                z.writestr("对照表.csv", "file")
                z.writestr(name, "Hello")
            return buf.getvalue()

        self.client.call = Mock(
            side_effect=[{"job_id": "j"}, {"state": "queued"}, archive("语料/0001.txt")]
        )
        lease.wait = Mock()
        path = cached(self.root, corpus, version, lease)
        self.assertEqual((path / "0001.txt").read_text(), "Hello")
        self.assertEqual(cached(self.root, corpus, version, lease), path)
        self.assertEqual(self.client.call.call_count, 3)
        self.assertEqual(
            self.client.call.call_args.args[0], "items/item/corpus-text/j?claim=3"
        )
        self.client.call.side_effect = [{"job_id": "j"}, archive("../escape.txt")]
        with self.assertRaisesRegex(RuntimeError, "语料文本不可用"):
            cached(self.root, corpus, "f" * 16, lease)
        self.assertFalse((self.root / "corpora" / "escape.txt").exists())
